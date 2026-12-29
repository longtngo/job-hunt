import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { overall, type EffectiveSkill, type JobDetail, type JobSkills, type JudgedOption, type ScoreOutput, type SkillResult } from '@jh/shared';
import { toast } from '@/lib/messages';
import { OPENED_FOR } from '@/lib/too-soon';
import { server } from '../../test/setup';
import { detail, testQueryClient } from '../../test/fixtures';
import { DetailSheet } from './DetailSheet';

vi.mock('@/lib/messages', async (orig) => ({ ...await orig<typeof import('@/lib/messages')>(), toast: Object.assign(vi.fn(), { error: vi.fn(), dismiss: vi.fn() }) }));

type Item = SkillResult['items'][number];
const option = (skill: string, o: Partial<JudgedOption> = {}): JudgedOption => ({ skill, match: 'no', by: null, year: null, evidence: '', ...o });
const item = (name: string, result: Item['result'], o: Partial<Item> = {}): Item => ({
  name, result, need: 'required', importance: 'normal', similarOk: false, quote: '', options: [option(name, result === 'missing' ? {} : { match: result === 'match' ? 'yes' : 'close', by: name, year: 2026 })], ...o,
});
const skill = (name: string, o: Partial<EffectiveSkill> = {}): EffectiveSkill => ({
  name, kind: 'tool', lastYear: 2026, platform: null, from: 'list', evidence: '', added: false, edit: null, state: 'now', why: 'recent', ownNow: true, ...o,
});
const result = (items: Item[], o: Partial<SkillResult> = {}): SkillResult => ({
  score: 5.1, limit: null, items, required: { matched: items.filter((i) => i.need === 'required' && i.result === 'match').length, total: items.filter((i) => i.need === 'required').length }, ...o,
});
const skills = (o: Partial<JobSkills> = {}): JobSkills => ({
  reason: null, error: null, attempts: 1, source: 'page', matchedAt: '2026-12-20T10:00:00.000Z', stale: false, result: result(ITEMS), aiSkills: 7, waiting: null, noTechnology: false, ...o,
});
const ITEMS = [
  item('APIs', 'match'),
  item('RAG / retrieval', 'close', { importance: 'core', options: [option('RAG / retrieval', { match: 'close', by: 'LangChain', year: 2026 })] }),
  item('Network access control', 'missing'),
  item('AI evals', 'missing'),
  item('MCP servers', 'missing', { importance: 'core' }),
  item('Kubernetes', 'match', { need: 'nice' }),
];

const AI: ScoreOutput = { score: 5, rationale: 'Fits well.', strengths: ['TS'], gaps: ['Cobol'], dealbreakersHit: [], breakdown: { skills: 7, level: 6, location: 10, pay: 5, culture: 6 } };
const job = (o: Partial<JobDetail> = {}) => detail(1, { scoreDetail: AI, score: 5.4, skillScore: 5.1, skillCounts: { matched: 1, total: 5 }, scoreShare: 80, scoreLine: 7, techs: ['Go'], ...o });

/** What the server holds: a test changes these, and `onPut` answers a change. */
let j: JobDetail;
let s: JobSkills;
let list: EffectiveSkill[];
let puts: { edits: Record<string, unknown> }[];
let posts: string[];
let onPut: (body: (typeof puts)[number]) => Promise<Response | void> | Response | void;
let onResumeOrRule: ReturnType<typeof vi.fn<(t: string) => void>>;

beforeEach(() => {
  localStorage.clear();
  vi.mocked(toast).mockClear();
  vi.mocked(toast.error).mockClear();
  j = job();
  s = skills();
  list = ['LangChain', 'APIs', 'Kubernetes'].map((n) => skill(n));
  puts = [];
  posts = [];
  onPut = () => undefined;
  onResumeOrRule = vi.fn<(t: string) => void>();
  server.use(
    http.get('*/api/jobs/:id', () => HttpResponse.json(j)),
    http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
    http.get('*/api/jobs/:id/skills', () => HttpResponse.json(s)),
    http.post('*/api/jobs/:id/skills', () => { posts.push('match'); return HttpResponse.json(s, { status: 202 }); }),
    http.post('*/api/jobs/viewed', () => HttpResponse.json({})),
    http.get('*/api/skills', () => HttpResponse.json({ skills: list })),
    http.put('*/api/skills', async ({ request }) => {
      const body = (await request.json()) as (typeof puts)[number];
      puts.push(body);
      return (await onPut(body)) ?? HttpResponse.json({ skills: list });
    }),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  // An Undo follows its row for a second (lib/return-focus): a test's end stops that, or the next one's row of the same name is focused.
  fireEvent.input(document.body);
});

const view = () => <QueryClientProvider client={testQueryClient()}><DetailSheet id={1} onClose={vi.fn()} onRule={onResumeOrRule} /></QueryClientProvider>;
const open = async () => {
  const r = render(view());
  await screen.findByRole('button', { name: 'Close' });
  return r;
};
const tab = (name: RegExp | string) => fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 });
const openSkills = async () => {
  const r = await open();
  tab(/^Skills/);
  await screen.findByRole('group', { name: 'View' });
  return r;
};
const badges = () => [...document.querySelectorAll<HTMLElement>('li[data-item]')];
const names = () => badges().map((b) => b.dataset.item);
const badge = (name: string) => badges().find((b) => b.dataset.item === name)!;
/** The tab's own part: Why, drawn beside it and hidden, says some of the same. */
const inTab = () => within(document.querySelector<HTMLElement>('[data-skills-home]')!);
const button = (name: string) => screen.getByRole('button', { name });
/** A tap, which `tooSoon` counts (a click with no detail is a key press). */
const tap = (el: HTMLElement) => fireEvent.click(el, { detail: 1 });
const said = () => vi.mocked(toast).mock.calls.map((c) => c[0]);
const undoLast = () => (vi.mocked(toast).mock.calls.at(-1)![1] as { undo: { run: () => Promise<unknown> } }).undo.run();
/** The server after "I have this" on MCP servers. */
const added = () => {
  j = job({ score: 6.1, skillScore: 6, skillCounts: { matched: 2, total: 5 } });
  s = skills({ result: result(ITEMS.map((i) => (i.name === 'MCP servers' ? item('MCP servers', 'match', { importance: 'core' }) : i)), { score: 6 }) });
};

describe('the Skills tab', () => {
  it('orders missing, close, have; key skills first, then shorter names; and counts each fold', async () => {
    await openSkills();
    expect(names()).toEqual(['MCP servers', 'AI evals', 'Network access control', 'RAG / retrieval', 'APIs', 'Kubernetes']);
    expect(screen.getByRole('tab', { name: 'Skills 1/5' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Job post' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Required 1 of 5' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Nice to have 1 of 1' })).toBeTruthy();
    expect(screen.getByText('Skill match 5.1, 80% of the score')).toBeTruthy();
    expect(screen.getByText('Key skill', { selector: 'p > span' })).toBeTruthy();
    expect(badge('MCP servers').textContent).toBe('Missing: Key skill: MCP servers');
    expect(badge('RAG / retrieval').textContent).toBe('Close: Key skill: RAG / retrieval 2026');
  });

  it('gives + to missing and close, X where a skill of yours stands behind, each named', async () => {
    await openSkills();
    const has = (name: string) => within(badge(name)).getAllByRole('button').slice(1).map((b) => b.getAttribute('aria-label'));
    expect(has('MCP servers')).toEqual(['I have MCP servers']);
    expect(has('RAG / retrieval')).toEqual(['I have RAG / retrieval', 'Turn off LangChain']);
    expect(has('Kubernetes')).toEqual(['Turn off Kubernetes']);
    expect(button('I have MCP servers').title).toBe('I have this');
    expect(button('Turn off LangChain').title).toBe('Turn off LangChain');
    // Real buttons, so the keyboard reaches each.
    for (const b of within(badge('RAG / retrieval')).getAllByRole('button')) expect([b.tagName, b.tabIndex]).toEqual(['BUTTON', 0]);
  });

  it('adds a skill, says the new score with an Undo, and keeps every badge where it was', async () => {
    onPut = () => added();
    await openSkills();
    const before = names();
    tap(button('I have MCP servers'));
    await waitFor(() => expect(said()).toEqual(['MCP servers added to My skills. Score 5.4 to 6.1.']));
    expect(puts).toEqual([{ edits: { 'MCP servers': { kind: 'practice', counts: 'always' } } }]);
    await waitFor(() => expect(badge('MCP servers').dataset.result).toBe('match'));
    expect(document.activeElement).toBe(within(badge('MCP servers')).getAllByRole('button')[0]);
    expect(names()).toEqual(before);
    expect(screen.getByRole('tab', { name: 'Skills 2/5' })).toBeTruthy();
    await undoLast();
    expect(puts[1]).toEqual({ edits: { 'MCP servers': null } });
  });

  it('says only the first sentence when the score did not change, or is not known', async () => {
    onPut = () => { s = skills(); };
    await openSkills();
    tap(button('Turn off LangChain'));
    await waitFor(() => expect(said()).toEqual(['LangChain is off for all jobs.']));
    vi.mocked(toast).mockClear();
    onPut = () => { j = job({ score: null }); };
    tap(button('Turn off APIs'));
    await waitFor(() => expect(said()).toEqual(['APIs is off for all jobs.']));
  });

  it('removes a skill you added', async () => {
    list = [skill('APIs', { added: true, edit: { name: 'APIs', kind: 'practice', counts: 'always' } })];
    await openSkills();
    tap(button('Turn off APIs'));
    await waitFor(() => expect(said()).toEqual(['APIs removed from My skills.']));
    expect(puts).toEqual([{ edits: { APIs: null } }]);
  });

  it('turns on again a skill you turned off that met it in full', async () => {
    s = skills({ result: result([item('RAG', 'missing', { options: [option('RAG', { by: 'LangChain', off: 'LangChain' }), option('Search')] })]) });
    list = [skill('LangChain', { edit: { name: 'LangChain', counts: 'never' } })];
    await openSkills();
    tap(button('I have RAG'));
    // No question: it is the one you turned off.
    await waitFor(() => expect(said()).toEqual(['LangChain is on again.']));
    expect(puts).toEqual([{ edits: { LangChain: null } }]);
  });

  it('ignores a second press on a badge within 800 ms, and takes the next one', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    onPut = () => { added(); list = [...list, skill('MCP servers')]; };
    await openSkills();
    tap(button('I have MCP servers'));
    await waitFor(() => expect(badge('MCP servers').dataset.result).toBe('match'));
    await waitFor(() => expect(said()).toHaveLength(1));
    now += 799;
    tap(button('Turn off MCP servers'));
    tap(within(badge('MCP servers')).getAllByRole('button')[0]);
    await new Promise((r) => setTimeout(r, 50));
    expect(puts).toHaveLength(1);
    expect(screen.queryByRole('dialog', { name: 'MCP servers' })).toBeNull();
    // Another badge is not held by it.
    tap(button('Turn off APIs'));
    await waitFor(() => expect(puts).toHaveLength(2));
    now += 2;
    tap(button('Turn off MCP servers'));
    await waitFor(() => expect(puts).toHaveLength(3));
  });

  it('keeps a box just opened through the second press of a double press, and shuts it at a later one', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    await openSkills();
    const name = () => within(badge('APIs')).getAllByRole('button')[0];
    tap(name());
    await screen.findByRole('dialog', { name: 'APIs' });
    now += 799;
    tap(name());
    expect(screen.queryByRole('dialog', { name: 'APIs' })).not.toBeNull();
    now += 2;
    tap(name());
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'APIs' })).toBeNull());
    // A key press is meant, however soon.
    tap(name());
    await screen.findByRole('dialog', { name: 'APIs' });
    fireEvent.click(name());
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'APIs' })).toBeNull());
  });

  /** "I have this" on a requirement that adds two names: the skill and the main language it is built on. */
  const addTwo = async () => {
    s = skills({ result: result([item('Ruby on Rails', 'missing')], { limit: { by: 'language', name: 'Ruby', quote: '', options: [option('Ruby')] } }) });
    onPut = (body) => {
      list = list.filter((x) => !(x.name in body.edits));
      for (const [name, edit] of Object.entries(body.edits)) if (edit) list.push(skill(name, { edit: { name, ...(edit as object) } }));
    };
    await openSkills();
    tap(button('I have Ruby on Rails'));
    await waitFor(() => expect(said()).toHaveLength(1));
    expect(Object.keys(puts[0].edits)).toEqual(['Ruby on Rails', 'Ruby']);
  };
  const otherWindow = (name: string) => {
    list = list.map((x) => (x.name === name ? skill(name, { edit: { name, kind: 'language', counts: 'half' } }) : x));
  };

  it('Undo leaves out a skill another window has changed since, and takes back the other', async () => {
    await addTwo();
    otherWindow('Ruby');
    expect(await undoLast()).toBeUndefined();
    expect(puts[1]).toEqual({ edits: { 'Ruby on Rails': null } });
  });

  it('Undo sends nothing, and says so, where every skill has been changed since', async () => {
    await addTwo();
    otherWindow('Ruby');
    otherWindow('Ruby on Rails');
    expect(await undoLast()).toBe('Changed since, so nothing was undone.');
    expect(puts).toHaveLength(1);
  });

  // lib/too-soon: a double press acts once, also where the box it was made in closes or has only just opened.
  it.each(['I have Kafka', 'Close'])('after %s in the box, the second press of a double press adds and opens nothing on the badges it uncovers', async (pressed) => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    // Not 0: lib/too-soon keeps the last pointer down's time and place from the tests before, and one "just now" holds what is drawn here.
    let drawn = 1e9;
    vi.spyOn(performance, 'now').mockImplementation(() => drawn);
    s = skills({ result: result([item('A queue', 'missing', { options: [option('Kafka'), option('RabbitMQ')] }), item('SDKs', 'missing')]) });
    await openSkills();
    tap(button('I have A queue'));
    const box = await screen.findByRole('dialog', { name: 'A queue' });
    drawn += OPENED_FOR;
    tap(within(box).getByRole('button', { name: pressed }));
    const sent = pressed === 'Close' ? 0 : 1;
    await waitFor(() => expect(puts).toHaveLength(sent));
    now += 799;
    tap(button('I have SDKs'));
    tap(within(badge('SDKs')).getAllByRole('button')[0]);
    await new Promise((r) => setTimeout(r, 50));
    expect(puts).toHaveLength(sent);
    expect(screen.queryByRole('dialog', { name: 'SDKs' })).toBeNull();
    now += 2;
    tap(button('I have SDKs'));
    await waitFor(() => expect(puts).toHaveLength(sent + 1));
  });

  it.each([['I have Kafka', 'I have A queue'], ['Turn off AWS', 'Turn off a skill for A cloud'], ['My skills', 'I have A queue']])('takes no finger on %s in a box that has only just been drawn, and takes a key', async (entry, opener) => {
    let drawn = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => drawn);
    list = [skill('AWS'), skill('GCP')];
    s = skills({ result: result([
      item('A queue', 'missing', { options: [option('Kafka'), option('RabbitMQ')] }),
      item('A cloud', 'match', { options: [option('AWS', { match: 'yes', by: 'AWS' }), option('GCP', { match: 'yes', by: 'GCP' })] }),
    ]) });
    await openSkills();
    tap(button(opener));
    const box = await screen.findByRole('dialog');
    const b = within(box).getByRole('button', { name: entry });
    const acted = () => puts.length + onResumeOrRule.mock.calls.length;
    drawn += OPENED_FOR - 1;
    tap(b);
    await new Promise((r) => setTimeout(r, 50));
    expect([acted(), screen.queryByRole('dialog') !== null]).toEqual([0, true]);
    fireEvent.click(b); // a key press
    await waitFor(() => expect(acted()).toBe(1));
  });

  it('holds no badge after a key press in the box, which uncovers nothing under a finger', async () => {
    s = skills({ result: result([item('A queue', 'missing', { options: [option('Kafka'), option('RabbitMQ')] }), item('SDKs', 'missing')]) });
    await openSkills();
    tap(button('I have A queue'));
    const box = await screen.findByRole('dialog', { name: 'A queue' });
    fireEvent.click(within(box).getByRole('button', { name: 'I have Kafka' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    tap(button('I have SDKs'));
    await waitFor(() => expect(puts).toHaveLength(2));
  });

  it('takes no press on a badge while its save is out, however long it takes', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    let release!: () => void;
    onPut = () => new Promise<void>((r) => { release = r; });
    await openSkills();
    tap(button('I have MCP servers'));
    await waitFor(() => expect(puts).toHaveLength(1));
    now += 5000;
    tap(button('I have MCP servers'));
    release();
    await waitFor(() => expect(said()).toHaveLength(1));
    expect(puts).toHaveLength(1);
    now += 5000;
    onPut = () => undefined;
    tap(button('I have MCP servers'));
    await waitFor(() => expect(puts).toHaveLength(2));
  });

  it('after an Undo from the message, leaves focus on the badge on show, not on Why\'s hidden note of the same name', async () => {
    s = skills({ result: result([item('Ruby', 'missing')], { limit: { by: 'language', name: 'Ruby', quote: 'q', options: [option('Ruby')] } }) });
    await openSkills();
    tap(button('I have Ruby'));
    await waitFor(() => expect(said()).toHaveLength(1));
    (document.activeElement as HTMLElement).blur();
    await undoLast();
    await waitFor(() => expect(document.activeElement).toBe(inTab().getAllByRole('listitem')[0]));
  });

  it('after an Undo of the note\'s I have this, leaves focus on the tab\'s note, not on Why\'s hidden one', async () => {
    s = skills({ result: result(ITEMS, { limit: { by: 'language', name: 'Ruby', quote: 'q', options: [option('Ruby')] } }) });
    await openSkills();
    tap(button('I have this'));
    await waitFor(() => expect(said()).toHaveLength(1));
    (document.activeElement as HTMLElement).blur();
    await undoLast();
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-skills-home] [data-item="Ruby"]')));
  });

  /** A layout: every badge is measured at this size. */
  const layout = () => {
    const at = { width: 120, height: 32 };
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ ...at, x: 0, y: 0, top: 0, left: 0, right: at.width, bottom: at.height, toJSON: () => ({}) }) as DOMRect);
    return at;
  };
  const least = (name: string) => [badge(name).style.minWidth, badge(name).style.minHeight, badge(name).style.width, badge(name).style.height];
  const FIRST = ['min(120px, 100%)', '32px', '', ''];

  it('keeps each badge at least as large as it was first drawn, through a press, the grid and a fold', async () => {
    const at = layout();
    onPut = () => added();
    await openSkills();
    expect(least('MCP servers')).toEqual(FIRST);
    at.width = 90;
    at.height = 50;
    tap(button('I have MCP servers'));
    await waitFor(() => expect(badge('MCP servers').dataset.result).toBe('match'));
    expect(least('MCP servers')).toEqual(FIRST);
    fireEvent.click(button('Grid'));
    fireEvent.click(button('Badges'));
    expect(least('MCP servers')).toEqual(FIRST);
    fireEvent.click(button('Required 2 of 5'));
    fireEvent.click(button('Required 2 of 5'));
    expect(least('MCP servers')).toEqual(FIRST);
    expect(least('APIs')).toEqual(FIRST);
  });

  it('measures a badge only once it is laid out, and afresh when the tab is opened again', async () => {
    const at = layout();
    at.width = 0;
    at.height = 0;
    await openSkills();
    expect(least('APIs')).toEqual(['', '', '', '']);
    at.width = 120;
    at.height = 32;
    fireEvent.click(button('Grid'));
    fireEvent.click(button('Badges'));
    expect(least('APIs')).toEqual(FIRST);
    at.width = 90;
    tab(/^Why/);
    tab(/^Skills/);
    await screen.findByRole('group', { name: 'View' });
    expect(least('APIs')).toEqual(['min(90px, 100%)', '32px', '', '']);
  });

  it('takes a badge\'s first size again when its list has another width, as when a phone is turned', async () => {
    const at = layout();
    let wide = 328;
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => wide);
    const seen = new Set<() => void>();
    vi.stubGlobal('ResizeObserver', class { constructor(private run: () => void) {} observe() { seen.add(this.run); } disconnect() { seen.delete(this.run); } });
    const resize = () => act(() => seen.forEach((run) => run()));
    // As a browser: a row's badges are stretched to its tallest, the minimum heights still set included.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const height = Math.max(at.height, ...Array.from(this.parentElement!.children, (li) => parseFloat((li as HTMLElement).style.minHeight) || 0));
      return { width: at.width, height } as DOMRect;
    });
    at.height = 70; // wrapped, on the narrow screen
    await openSkills();
    expect(least('APIs')).toEqual(['min(120px, 100%)', '70px', '', '']);
    at.width = 200;
    at.height = 32;
    resize(); // the list grew taller, not wider: the first size stays
    expect(least('APIs')).toEqual(['min(120px, 100%)', '70px', '', '']);
    wide = 768;
    resize();
    for (const name of ['APIs', 'MCP servers']) expect(least(name)).toEqual(['min(200px, 100%)', '32px', '', '']);
    wide = 0; // not on show: nothing to measure
    at.width = 0;
    resize();
    wide = 328;
    at.width = 90;
    at.height = 50;
    resize();
    expect(least('APIs')).toEqual(['min(90px, 100%)', '50px', '', '']);
    fireEvent.click(button('Grid'));
    expect(seen.size).toBe(0); // no list left to watch
    vi.unstubAllGlobals();
  });

  it('keeps the place of the line about technology when a press removes it', async () => {
    s = skills({ noTechnology: true });
    onPut = () => { s = skills(); };
    await openSkills();
    const line = () => inTab().getByText('This post names no technology, only general skills.');
    expect(line().className).not.toContain('invisible');
    tap(button('I have MCP servers'));
    await waitFor(() => expect(line().className).toContain('invisible'));
    expect(line().getAttribute('aria-hidden')).toBe('true');
  });

  it('has no line about technology to keep a place for where there never was one', async () => {
    await openSkills();
    expect(inTab().queryByText('This post names no technology, only general skills.')).toBeNull();
  });

  it('shows a ring on a badge that keyboard focus comes back to', async () => {
    await openSkills();
    for (const c of ['focus-visible:outline-2', 'focus-visible:outline-solid', 'focus-visible:outline-ring']) expect(badge('APIs').className).toContain(c);
  });

  it('keeps the place of the note a press lifts, so no badge moves up', async () => {
    const limit = { by: 'language' as const, name: 'Ruby', quote: 'We are a Rails shop.', options: [option('Ruby')] };
    s = skills({ result: result(ITEMS, { limit }) });
    onPut = () => { s = skills(); };
    await openSkills();
    const note = () => inTab().getByText('Skills held at 4: the main language is Ruby.').closest('[data-item]')!.parentElement!;
    expect([note().hasAttribute('inert'), note().className]).toEqual([false, '']);
    tap(button('I have this'));
    await waitFor(() => expect(note().hasAttribute('inert')).toBe(true));
    expect(note().className).toBe('invisible');
  });

  const nameButton = (row: string) => within(badge(row)).getAllByRole('button')[0];
  /** What a second Enter would do: press what has focus. */
  const again = async () => { fireEvent.click(document.activeElement!); await act(() => new Promise((r) => setTimeout(r, 30))); };
  const TWO = () => item('A queue', 'match', { options: [option('Kafka', { match: 'yes', by: 'Kafka' }), option('Docker', { match: 'yes', by: 'Docker' })] });

  it('after a press in the box, gives focus to the badge\'s name, never to a button that acts', async () => {
    s = skills({ result: result([TWO()]) });
    list = [skill('Kafka'), skill('Docker')];
    await openSkills();
    act(() => button('Turn off a skill for A queue').focus());
    fireEvent.click(button('Turn off a skill for A queue'));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'A queue' })).getByRole('button', { name: 'Turn off Kafka' }));
    await waitFor(() => expect(document.activeElement).toBe(nameButton('A queue')));
    await again();
    expect(puts).toHaveLength(1);
  });

  it('after a press in the grid\'s question, gives focus to the row', async () => {
    s = skills({ result: result([item('A queue', 'missing', { options: [option('Kafka'), option('RabbitMQ')] })]) });
    await openSkills();
    fireEvent.click(button('Grid'));
    act(() => button('I have A queue').focus());
    fireEvent.click(button('I have A queue'));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'A queue' })).getByRole('button', { name: 'I have Kafka' }));
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('tr[data-item="A queue"]')));
    await again();
    expect(puts).toHaveLength(1);
  });

  it.each([['one option', ['Ruby']], ['a choice', ['Ruby', 'Elixir']]])('after the note\'s I have this (%s), gives focus to what holds the note, in the tab and in Why', async (_, options) => {
    s = skills({ result: result(ITEMS, { limit: { by: 'language', name: 'Ruby', quote: 'q', options: options.map((o) => option(o)) } }) });
    const press = async (home: () => HTMLElement, name: string) => {
      const link = within(home()).getByRole('button', { name: 'I have this' });
      act(() => link.focus());
      fireEvent.click(link);
      if (options.length > 1) fireEvent.click(within(await screen.findByRole('dialog', { name: 'Ruby' })).getByRole('button', { name: `I have ${name}` }));
      await waitFor(() => expect(document.activeElement).toBe(home()));
    };
    await open();
    await screen.findByRole('heading', { name: '1 of 5 required skills' });
    await press(() => screen.getByTestId('why'), options[0]);
    await waitFor(() => expect(said()).toHaveLength(1));
    tab(/^Skills/);
    await screen.findByRole('group', { name: 'View' });
    await press(() => document.querySelector<HTMLElement>('[data-skills-home]')!, options[0]);
  });

  it('takes no press on a badge while its Undo is out', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    await openSkills();
    tap(button('I have MCP servers'));
    await waitFor(() => expect(said()).toHaveLength(1));
    let release!: () => void;
    onPut = () => new Promise<void>((r) => { release = r; });
    const undone = undoLast();
    await waitFor(() => expect(puts).toHaveLength(2));
    now += 5000;
    tap(button('I have MCP servers'));
    onPut = () => undefined;
    await act(async () => {
      release();
      await undone;
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(puts).toHaveLength(2);
    now += 5000;
    tap(button('I have MCP servers'));
    await waitFor(() => expect(puts).toHaveLength(3));
  });

  it('sends nothing for a skill that another change has removed meanwhile', async () => {
    s = skills({ result: result([item('APIs', 'match'), item('REST', 'match', { options: [option('REST', { match: 'yes', by: 'APIs' })] })]) });
    list = [skill('APIs', { added: true, edit: { name: 'APIs', kind: 'practice', counts: 'always' } })];
    onPut = () => { list = []; };
    await openSkills();
    tap(within(badge('APIs')).getByRole('button', { name: 'Turn off APIs' }));
    tap(within(badge('REST')).getByRole('button', { name: 'Turn off APIs' }));
    await waitFor(() => expect(said()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(puts).toHaveLength(1);
    expect(said()).toEqual(['APIs removed from My skills.']);
  });

  it('sends nothing from the box either for a skill that is gone', async () => {
    s = skills({ result: result([item('A queue', 'match', { options: [option('Kafka', { match: 'yes', by: 'Kafka' }), option('Docker', { match: 'yes', by: 'Docker' })] })]) });
    list = [];
    await openSkills();
    fireEvent.click(button('Turn off a skill for A queue'));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'A queue' })).getByRole('button', { name: 'Turn off Kafka' }));
    await act(() => new Promise((r) => setTimeout(r, 80)));
    expect([puts.length, said().length]).toEqual([0, 0]);
  });

  it('after an Undo that brings no note back, leaves focus off the place kept for it', async () => {
    s = skills({ result: result(ITEMS, { limit: { by: 'language', name: 'Ruby', quote: 'q', options: [option('Ruby')] } }) });
    onPut = () => { s = skills(); };
    await openSkills();
    tap(button('I have this'));
    await waitFor(() => expect(said()).toHaveLength(1));
    (document.activeElement as HTMLElement).blur();
    await undoLast();
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-job-title]')));
  });

  it('counts the change from the job as it is just before the save, and says nothing of it when that cannot be read', async () => {
    onPut = () => added();
    await openSkills();
    j = job({ score: 5.9 }); // changed since the page read it
    tap(button('I have MCP servers'));
    await waitFor(() => expect(said()).toEqual(['MCP servers added to My skills. Score 5.9 to 6.1.']));
    vi.mocked(toast).mockClear();
    let reads = 0;
    server.use(http.get('*/api/jobs/:id', () => (reads++ === 0 ? HttpResponse.json({ message: 'no' }, { status: 500 }) : HttpResponse.json(job({ score: 2 })))));
    tap(button('Turn off Kubernetes'));
    await waitFor(() => expect(said()).toEqual(['Kubernetes is off for all jobs.']));
  });

  it('offers no + or X for a name longer than a skill may be, and cuts none', async () => {
    const long = 'x'.repeat(81);
    const fits = 'y'.repeat(80);
    s = skills({ result: result(
      [item(long, 'missing'), item(fits, 'missing'), item('proven', 'match', { options: [option(long, { match: 'yes' })] }), item('either', 'missing', { options: [option(long), option('Kafka')] }), item('off', 'missing', { options: [option(long, { by: 'Go', off: 'Go' })] })],
      { limit: { by: 'language', name: long, quote: 'q', options: [option(long)] } },
    ) });
    await openSkills();
    const has = (name: string) => within(badge(name)).getAllByRole('button').length - 1;
    expect([has(long), has(fits), has('proven'), has('either'), has('off')]).toEqual([0, 1, 0, 1, 1]);
    expect(badge(long).textContent).toContain(long);
    expect(inTab().queryByRole('button', { name: 'I have this' })).toBeNull();
    fireEvent.click(within(badge(long)).getByRole('button'));
    expect(within(await screen.findByRole('dialog', { name: long })).queryByRole('button', { name: /^I have/ })).toBeNull();
    fireEvent.click(within(screen.getByRole('dialog', { name: long })).getByRole('button', { name: 'Close' }));
    tap(button('I have either'));
    expect(within(await screen.findByRole('dialog', { name: 'either' })).getAllByRole('button', { name: /^I have/ }).map((b) => b.getAttribute('aria-label'))).toEqual(['I have Kafka']);
    fireEvent.click(button('Grid'));
    expect(within(document.querySelector<HTMLElement>(`tr[data-item="${long}"]`)!).queryByRole('button')).toBeNull();
    expect(within(document.querySelector<HTMLElement>(`tr[data-item="${fits}"]`)!).getByRole('button', { name: `I have ${fits}` })).toBeTruthy();
  });

  it('after an Undo pressed once you are on another job, leaves focus on that job\'s title', async () => {
    const qc = testQueryClient();
    const at = (id: number) => <QueryClientProvider client={qc}><DetailSheet id={id} onClose={vi.fn()} /></QueryClientProvider>;
    server.use(http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(params.id === '1' ? j : { ...job(), id: 2, title: 'Other job' })));
    const r = render(at(1));
    await screen.findByRole('button', { name: 'Close' });
    tab(/^Skills/);
    await screen.findByRole('group', { name: 'View' });
    tap(button('I have MCP servers'));
    await waitFor(() => expect(said()).toHaveLength(1));
    r.rerender(at(2));
    await screen.findByRole('heading', { name: 'Other job' });
    tab(/^Skills/);
    await screen.findByRole('group', { name: 'View' });
    act(() => (document.activeElement as HTMLElement).blur());
    await undoLast();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Other job' })));
  });

  it('in the grid, shows focus on a row and keeps the Used column to the edge', async () => {
    await openSkills();
    fireEvent.click(button('Grid'));
    expect(document.querySelector('tr[data-item="APIs"]')!.className).toContain('focus-visible:outline-2');
    for (const cell of [screen.getAllByRole('columnheader', { name: 'Used' })[0], document.querySelector('tr[data-item="APIs"] td:last-child')!]) expect(cell.className).not.toContain('pr-2');
  });

  it('leaves the badge as it was when the save fails, says so, and tries again', async () => {
    let fail = true;
    onPut = () => { if (fail) return HttpResponse.json({ message: 'Disk full' }, { status: 500 }); added(); };
    await openSkills();
    tap(button('I have MCP servers'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    const [text, options] = vi.mocked(toast.error).mock.calls[0];
    expect(text).toBe("Couldn't save that skill. Disk full");
    expect(badge('MCP servers').dataset.result).toBe('missing');
    expect(toast).not.toHaveBeenCalled();
    fail = false;
    options!.action!.onClick();
    await waitFor(() => expect(badge('MCP servers').dataset.result).toBe('match'));
    await waitFor(() => expect(said()).toHaveLength(1));
  });

  it('sends two changes one after the other, each made from the list as it then is; the first may fail', async () => {
    let release!: (r: Response) => void;
    onPut = () => new Promise<Response>((r) => { release = r; });
    await openSkills();
    tap(button('Turn off LangChain'));
    await waitFor(() => expect(puts).toHaveLength(1));
    tap(button('Turn off APIs'));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(puts).toHaveLength(1); // not beside the first
    // What the list holds by the second's turn: its Undo restores this, not what it held at the press.
    list = [skill('APIs', { edit: { name: 'APIs', counts: 'half' } })];
    onPut = () => undefined;
    release(HttpResponse.json({ message: 'no' }, { status: 500 }));
    await waitFor(() => expect(said()).toEqual(['APIs is off for all jobs.']));
    expect(puts[1]).toEqual({ edits: { APIs: { counts: 'never' } } });
    expect(toast.error).toHaveBeenCalledTimes(1);
    await undoLast();
    expect(puts[2]).toEqual({ edits: { APIs: { counts: 'half' } } });
  });

  it('asks which of several options, on + and on X', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    list = [skill('AWS'), skill('GCP')];
    s = skills({ result: result([
      item('A queue', 'missing', { options: [option('Kafka'), option('RabbitMQ')] }),
      item('A cloud', 'match', { options: [option('AWS', { match: 'yes', by: 'AWS', year: 2025 }), option('GCP', { match: 'yes', by: 'GCP' })] }),
    ]) });
    await openSkills();
    tap(button('I have A queue'));
    let box = await screen.findByRole('dialog', { name: 'A queue' });
    expect(puts).toHaveLength(0);
    expect(within(box).getAllByRole('button', { name: /^I have/ }).map((b) => b.getAttribute('aria-label'))).toEqual(['I have Kafka', 'I have RabbitMQ']);
    fireEvent.click(within(box).getByRole('button', { name: 'I have RabbitMQ' }));
    await waitFor(() => expect(said()).toEqual(['RabbitMQ added to My skills.']));
    expect(screen.queryByRole('dialog', { name: 'A queue' })).toBeNull();
    now += 801; // a press of its own, not the second of a double press on the box
    tap(button('Turn off a skill for A cloud'));
    box = await screen.findByRole('dialog', { name: 'A cloud' });
    expect(within(box).getByText('Used 2025')).toBeTruthy();
    expect(within(box).getByText('On your resume, no year')).toBeTruthy();
    fireEvent.click(within(box).getByRole('button', { name: 'Turn off GCP' }));
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).toEqual({ edits: { GCP: { counts: 'never' } } });
  });

  it('asks which one on +, also where one of them is close already', async () => {
    s = skills({ result: result([item('A queue', 'close', { options: [option('Kafka', { match: 'close', by: 'SQS' }), option('RabbitMQ')] })]) });
    await openSkills();
    tap(button('I have A queue'));
    const box = await screen.findByRole('dialog', { name: 'A queue' });
    expect(within(box).getAllByRole('button', { name: /^I have/ })).toHaveLength(2);
    expect(within(box).queryByRole('button', { name: /^Turn off/ })).toBeNull();
  });

  it('turns an open box into the question when + is pressed beside it', async () => {
    s = skills({ result: result([item('A queue', 'missing', { options: [option('Kafka'), option('RabbitMQ')] })]) });
    await openSkills();
    fireEvent.click(within(badge('A queue')).getAllByRole('button')[0]);
    await screen.findByRole('dialog', { name: 'A queue' });
    await new Promise((r) => setTimeout(r, 50)); // Radix listens for an outside press from a task after the box is drawn
    const plus = button('I have A queue');
    fireEvent.pointerDown(plus, { button: 0 });
    fireEvent.click(plus);
    await new Promise((r) => setTimeout(r, 50));
    expect(within(screen.getByRole('dialog', { name: 'A queue' })).getByRole('button', { name: 'I have Kafka' })).toBeTruthy();
  });

  it('opens on the name a box of what stands behind it, which Escape closes and nothing else', async () => {
    await openSkills();
    const name = within(badge('RAG / retrieval')).getAllByRole('button')[0];
    act(() => name.focus());
    fireEvent.click(name);
    const box = await screen.findByRole('dialog', { name: 'RAG / retrieval' });
    expect(within(box).getByText('Close, not enough for a key skill')).toBeTruthy();
    expect(within(box).getByText('LangChain')).toBeTruthy();
    expect(within(box).getByText('Used 2026')).toBeTruthy();
    expect(within(box).getByText(/Applies to all jobs\./)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(within(box).getByRole('heading')));
    fireEvent.click(within(box).getByRole('button', { name: 'My skills' }));
    expect(onResumeOrRule).toHaveBeenCalledWith('#my-skills h2');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'RAG / retrieval' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(name));
    expect(screen.getByRole('tab', { name: /^Skills/ })).toBeTruthy();
  });

  it('says Counts half of a close skill that is not key, and Not on your resume of one you lack', async () => {
    s = skills({ result: result([item('SDKs', 'close'), item('CLIs', 'missing')]) });
    await openSkills();
    fireEvent.click(within(badge('SDKs')).getAllByRole('button')[0]);
    expect(within(await screen.findByRole('dialog', { name: 'SDKs' })).getByText('Close, counts half')).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'SDKs' })).getByRole('button', { name: 'Close' }));
    fireEvent.click(within(badge('CLIs')).getAllByRole('button')[0]);
    const box = await screen.findByRole('dialog', { name: 'CLIs' });
    expect(within(box).getByText('Not on your resume')).toBeTruthy();
    expect(within(box).getByRole('button', { name: 'I have CLIs' })).toBeTruthy();
  });

  describe('a group met by one skill while you lack another', () => {
    const cloud = (o: Partial<Item> = {}) => item('A cloud', 'match', {
      similarOk: true, options: [option('GCP', { match: 'close', by: 'AWS', year: 2026 }), option('AWS', { match: 'yes', by: 'AWS', year: 2026 }), option('Fly.io')], ...o,
    });
    const chips = () => within(badge('A cloud')).getAllByRole('listitem').map((x) => [x.dataset.result, x.textContent, ...within(x).getAllByRole('button').slice(1).map((b) => b.getAttribute('aria-label'))]);

    it('shows a badge a skill, with + on each you lack and X on yours; any other group stays one badge', async () => {
      s = skills({ result: result([
        cloud(),
        item('All yours', 'match', { options: [option('Jest', { match: 'yes', by: 'Jest' }), option('Vitest', { match: 'yes', by: 'Vitest' })] }),
        item('Only close', 'close', { options: [option('Kafka', { match: 'close', by: 'SQS' }), option('RabbitMQ')] }),
      ]) });
      await openSkills();
      expect(chips()).toEqual([
        ['close', 'Close: GCP', 'I have GCP'],
        ['match', 'You have it: AWS 2026', 'Turn off AWS'],
        ['missing', 'Missing: Fly.io', 'I have Fly.io'],
      ]);
      for (const name of ['All yours', 'Only close']) expect(within(badge(name)).queryAllByRole('listitem')).toEqual([]);
    });

    it('takes a press on one skill right after another, and stays a group once you have them all', async () => {
      s = skills({ result: result([cloud()]) });
      onPut = () => {
        if (puts.length < 2) return;
        s = skills({ result: result([cloud({ options: ['GCP', 'AWS', 'Fly.io'].map((n) => option(n, { match: 'yes', by: n })) })]) });
      };
      await openSkills();
      tap(button('I have GCP'));
      expect(document.activeElement).toBe(within(badge('A cloud: GCP')).getAllByRole('button')[0]);
      tap(button('I have Fly.io'));
      // The second tap of a double tap opens no box.
      tap(within(badge('A cloud: Fly.io')).getAllByRole('button')[0]);
      expect(screen.queryByRole('dialog', { name: 'A cloud' })).toBeNull();
      await waitFor(() => expect(puts.map((p) => Object.keys(p.edits))).toEqual([['GCP'], ['Fly.io']]));
      await waitFor(() => expect(chips().map((c) => c[0])).toEqual(['match', 'match', 'match']));
    });

    it('keeps the size of each skill\'s badge through a press', async () => {
      const at = layout();
      list = [skill('AWS')];
      s = skills({ result: result([cloud()]) });
      onPut = () => { s = skills({ result: result([cloud({ options: [option('GCP'), option('AWS', { off: 'AWS' }), option('Fly.io')], result: 'missing' })]) }); };
      await openSkills();
      at.width = 90;
      tap(button('Turn off AWS'));
      await waitFor(() => expect(badge('A cloud: AWS').dataset.result).toBe('missing'));
      expect(least('A cloud: AWS')).toEqual(FIRST);
      expect(document.activeElement).toBe(within(badge('A cloud: AWS')).getAllByRole('button')[0]); // not the + that took the X's place
    });

    it('names every skill of the group in its box: yours first, then the ones you lack', async () => {
      s = skills({ result: result([cloud({ options: [option('GCP', { match: 'close', by: 'AWS', year: 2026 }), option('Lambdas', { match: 'yes', by: 'AWS', year: 2026 }), option('Fly.io')] })]) });
      await openSkills();
      fireEvent.click(within(badge('A cloud: GCP')).getAllByRole('button')[0]);
      const box = await screen.findByRole('dialog', { name: 'A cloud' });
      expect(within(box).getByText('You have 1 of 3. One is enough.')).toBeTruthy();
      expect(within(box).getAllByRole('listitem').map((x) => x.textContent)).toEqual(['LambdasAWS, used 2026Turn off AWS', 'GCPClose: AWSI have this', 'Fly.ioNot on your resumeI have this']);
    });

    it('after a press in its box, and its Undo, gives focus to the skill pressed, or in the grid to the group', async () => {
      s = skills({ result: result([cloud()]) });
      await openSkills();
      const name = (n: string) => within(badge(`A cloud: ${n}`)).getAllByRole('button')[0];
      act(() => name('AWS').focus());
      fireEvent.click(name('AWS'));
      fireEvent.click(within(await screen.findByRole('dialog', { name: 'A cloud' })).getByRole('button', { name: 'I have GCP' }));
      await waitFor(() => expect(document.activeElement).toBe(name('GCP')));
      await waitFor(() => expect(said()).toHaveLength(1));
      await act(() => undoLast());
      await waitFor(() => expect(document.activeElement).toBe(badge('A cloud: GCP')));
      fireEvent.click(within(badge('A cloud: Fly.io')).getByRole('button', { name: 'I have Fly.io' }));
      await waitFor(() => expect(said()).toHaveLength(2));
      fireEvent.click(button('Grid'));
      await act(() => undoLast());
      await waitFor(() => expect(document.activeElement).toBe(document.querySelector('tr[data-item="A cloud"]')));
    });

    it('offers no + or X for a name longer than a skill may be, and says of an old or turned off skill why it does not count', async () => {
      const long = 'x'.repeat(81);
      s = skills({ result: result([cloud({ options: [option('NodeJS', { match: 'yes', by: 'Node.js', year: 2025 }), option(long), option(`${long}y`, { match: 'yes' }), option('PHP', { match: 'close', by: 'PHP', year: 2009 }), option('Go', { off: 'Go' })] })]) });
      await openSkills();
      expect(chips().map((c) => c.slice(2))).toEqual([['Turn off Node.js'], [], [], ['I have PHP'], ['I have Go']]);
      fireEvent.click(within(badge('A cloud: PHP')).getAllByRole('button')[0]);
      const box = await screen.findByRole('dialog', { name: 'A cloud' });
      expect(within(box).getByText('Used 2025')).toBeTruthy(); // one skill, spelt two ways
      expect(within(box).getByText('Close: used 2009')).toBeTruthy();
      expect(within(box).getByText('Turned off')).toBeTruthy();
    });

    it('takes a second skill from the grid\'s box while the first is still being saved', async () => {
      s = skills({ result: result([cloud()]) });
      let save: () => void = vi.fn();
      onPut = () => (puts.length === 1 ? new Promise<void>((r) => { save = r; }) : undefined);
      await openSkills();
      fireEvent.click(button('Grid'));
      const grid = document.querySelector<HTMLElement>('tr[data-item="A cloud"]')!;
      for (const n of ['GCP', 'Fly.io']) {
        fireEvent.click(within(grid).getByRole('button', { name: 'AWS' }));
        fireEvent.click(within(await screen.findByRole('dialog', { name: 'A cloud' })).getByRole('button', { name: `I have ${n}` }));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'A cloud' })).toBeNull());
      }
      await waitFor(() => expect(puts).toHaveLength(1));
      save();
      await waitFor(() => expect(puts.map((p) => Object.keys(p.edits))).toEqual([['GCP'], ['Fly.io']]));
    });

    it('says in the grid what you have and what you lack', async () => {
      s = skills({ result: result([cloud()]) });
      await openSkills();
      fireEvent.click(button('Grid'));
      expect(document.querySelector('tr[data-item="A cloud"]')!.textContent).toContain('AWS. You lack GCP and Fly.io');
    });
  });

  it('where only close skills stand in a group, its box can add the one asked for or turn yours off', async () => {
    s = skills({ result: result([item('A queue', 'close', { importance: 'core', similarOk: true, options: [option('Kafka', { match: 'close', by: 'SQS' }), option('RabbitMQ')] })]) });
    await openSkills();
    fireEvent.click(within(badge('A queue')).getAllByRole('button')[0]);
    const box = await screen.findByRole('dialog', { name: 'A queue' });
    expect(within(box).getAllByRole('listitem').map((x) => x.textContent)).toEqual(['KafkaClose: SQSI have thisTurn off SQS', 'RabbitMQNot on your resumeI have this']);
    // A key skill, but the post accepts something similar.
    expect(within(box).getByText('Close, counts half')).toBeTruthy();
    fireEvent.click(button('Grid'));
    expect(document.querySelector('tr[data-item="A queue"]')!.textContent).toContain('Counts half');
  });

  it('keeps Badges or Grid, and the folds, from one job to the next', async () => {
    const first = await openSkills();
    expect(button('Badges').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button('Grid'));
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent).slice(0, 4)).toEqual(['Result', 'Asked for', 'You have', 'Used']);
    fireEvent.click(button('Nice to have 1 of 1'));
    expect(screen.getAllByRole('table')).toHaveLength(1);
    first.unmount();
    await openSkills();
    expect(button('Grid').getAttribute('aria-pressed')).toBe('true');
    expect(button('Nice to have 1 of 1').getAttribute('aria-expanded')).toBe('false');
    expect(button('Required 1 of 5').getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(button('Badges'));
    expect(badges().length).toBeGreaterThan(0);
  });

  it('in the grid says what you have, how much it counts, and offers I have this', async () => {
    s = skills({ result: result([...ITEMS, item('A queue', 'missing', { options: [option('Kafka'), option('RabbitMQ')] })]) });
    onPut = () => added();
    await openSkills();
    fireEvent.click(button('Grid'));
    const row = (name: string) => document.querySelector<HTMLElement>(`tr[data-item="${name}"]`)!;
    expect(row('RAG / retrieval').textContent).toBe('Close: Key skill: RAG / retrievalLangChainNot enough for a key skill2026');
    expect(row('A queue').textContent).toContain('Any of: Kafka, RabbitMQ');
    fireEvent.click(within(row('RAG / retrieval')).getByRole('button', { name: 'LangChain' }));
    expect(await screen.findByRole('dialog', { name: 'RAG / retrieval' })).toBeTruthy();
    tap(button('I have MCP servers'));
    expect(document.activeElement).toBe(row('MCP servers'));
    await waitFor(() => expect(said()).toEqual(['MCP servers added to My skills. Score 5.4 to 6.1.']));
    await waitFor(() => expect(within(row('MCP servers')).queryByRole('button', { name: 'I have MCP servers' })).toBeNull());
  });

  it('adds Ruby on Rails and Ruby in one change from the badge, and Ruby alone from the note', async () => {
    const limit = { by: 'language' as const, name: 'Ruby', quote: 'We are a Rails shop. '.repeat(10), options: [option('Ruby')] };
    s = skills({ result: result([item('Ruby on Rails', 'missing')], { limit }) });
    await openSkills();
    expect(inTab().getByText('Skills held at 4: the main language is Ruby.')).toBeTruthy();
    expect(inTab().getByText(`${limit.quote.slice(0, 147)}...`)).toBeTruthy();
    tap(button('I have Ruby on Rails'));
    await waitFor(() => expect(said()).toEqual(['Ruby on Rails and Ruby added to My skills.']));
    expect(puts[0]).toEqual({ edits: { 'Ruby on Rails': { kind: 'practice', counts: 'always' }, Ruby: { kind: 'language', counts: 'always' } } });
    await undoLast();
    expect(puts[1]).toEqual({ edits: { 'Ruby on Rails': null, Ruby: null } });
    tap(button('I have this'));
    await waitFor(() => expect(puts).toHaveLength(3));
    expect(puts[2]).toEqual({ edits: { Ruby: { kind: 'language', counts: 'always' } } });
  });

  it.each([
    ['product', 'Stripe', 'Skills held at 4: the job needs Stripe.', 0],
    ['kind', 'Mobile apps', 'Skills held at 4: Mobile apps is not on your resume.', 1],
  ] as const)('words the %s limit', async (by, name, words, offers) => {
    s = skills({ result: result(ITEMS, { limit: { by, name, quote: 'q', options: [option(name)] } }) });
    await openSkills();
    expect(inTab().getByText(words)).toBeTruthy();
    expect(inTab().queryAllByRole('button', { name: 'I have this' })).toHaveLength(offers);
  });

  it('asks which main language from the note when there are several', async () => {
    s = skills({ result: result(ITEMS, { limit: { by: 'language', name: 'Ruby or Elixir', quote: 'q', options: [option('Ruby'), option('Elixir')] } }) });
    await openSkills();
    tap(button('I have this'));
    const box = await screen.findByRole('dialog', { name: 'Ruby or Elixir' });
    fireEvent.click(within(box).getByRole('button', { name: 'I have Elixir' }));
    await waitFor(() => expect(puts).toEqual([{ edits: { Elixir: { kind: 'language', counts: 'always' } } }]));
  });

  it('says that a post names no technology, and that your own rating replaces the match', async () => {
    s = skills({ noTechnology: true });
    j = job({ yourScores: { skills: 8 } });
    await openSkills();
    expect(inTab().getByText('This post names no technology, only general skills.')).toBeTruthy();
    expect(inTab().getByText('Your own rating, 8.0, replaces the match.')).toBeTruthy();
    expect(inTab().queryByText(/of the score/)).toBeNull();
  });

  it.each([
    ['matching', { reason: 'running' as const, result: null }, { matching: true as const, score: null, skillScore: null, skillCounts: null }, 'Matching your skills. About half a minute.', null],
    ['queued behind your own rating', { reason: 'queued' as const, result: null }, { skillScore: null }, 'Matching your skills.', null],
    ['matched for the first time with a number shown', { reason: 'running' as const, result: null }, { skillScore: null }, 'Matching your skills.', null],
    ['paused', { reason: 'paused' as const, result: null, waiting: 'Waiting: Claude paused' }, { skillScore: null }, 'Waiting: Claude paused', 'Try again'],
    ['waiting on a list that errs', { reason: 'list pending' as const, result: null, error: 'List broke' }, { skillScore: null }, 'List broke', 'Try again'],
    ['failed', { reason: 'failed' as const, result: null, error: 'boom' }, { skillScore: null }, "Your skills could not be matched. This is the AI's score.", 'Try again'],
    ['list failed', { reason: 'list failed' as const, result: null, error: 'boom' }, { skillScore: null }, "Your skills could not be matched. This is the AI's score.", 'Try again'],
    ['not matched', { reason: 'not matched' as const, result: null }, { skillScore: null }, "Skills not matched yet. This is the AI's score.", 'Match my skills'],
    ['a post with no skills', { reason: 'no skills listed' as const, result: result([], { score: null }) }, { skillScore: null }, "This post lists no skills. This is the AI's score.", null],
    ['the job\'s spinner before its skills catch up', {}, { matching: true as const, score: null, skillScore: null, skillCounts: null }, 'Matching your skills. About half a minute.', null],
  ])('shows %s in the badges\' place', async (_, o, d, words, press) => {
    s = skills(o);
    j = job(d);
    await open();
    tab(/^Skills/);
    expect(await screen.findByText(words, { selector: '[data-skills-home] *' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'View' })).toBeNull();
    if (press) {
      const b = within(document.querySelector<HTMLElement>('[data-skills-home]')!).getByRole('button', { name: press });
      act(() => b.focus());
      fireEvent.click(b);
      fireEvent.click(b);
      expect(document.activeElement).toBe(document.querySelector('[data-skills-home]'));
      await waitFor(() => expect(posts).toEqual(['match']));
      await new Promise((r) => setTimeout(r, 30));
      expect(posts).toEqual(['match']);
    }
  });

  it('takes Try again once more after the press was refused', async () => {
    let tries = 0;
    server.use(http.post('*/api/jobs/:id/skills', () => { tries++; return HttpResponse.json({ message: 'no finished read' }, { status: 409 }); }));
    s = skills({ reason: 'failed', result: null });
    j = job({ skillScore: null });
    await open();
    tab(/^Skills/);
    const again = await inTab().findByRole('button', { name: 'Try again' });
    fireEvent.click(again);
    await waitFor(() => expect(tries).toBe(1));
    await new Promise((r) => setTimeout(r, 50));
    fireEvent.click(again);
    await waitFor(() => expect(tries).toBe(2));
  });

  it('keeps a match behind the score on show while a new one is made', async () => {
    s = skills({ reason: 'queued' });
    await openSkills();
    expect(badges()).toHaveLength(6);
  });

  it('says why the skills could not be loaded, and asks again', async () => {
    let fail = true;
    server.use(http.get('*/api/jobs/:id/skills', () => (fail ? HttpResponse.json({ message: 'Broken' }, { status: 500 }) : HttpResponse.json(s))));
    await open();
    tab(/^Skills/);
    expect(await inTab().findByRole('alert')).toBeTruthy();
    expect(inTab().getByText('Broken')).toBeTruthy();
    fail = false;
    fireEvent.click(inTab().getByRole('button', { name: 'Try again' }));
    await screen.findByRole('group', { name: 'View' });
  });

  it('asks again while a match is made, and then reads the job again', async () => {
    let reads = 0;
    let asked = 0;
    server.use(
      http.get('*/api/jobs/:id', () => { reads++; return HttpResponse.json(j); }),
      http.get('*/api/jobs/:id/skills', () => { asked++; return HttpResponse.json(s); }),
    );
    s = skills({ reason: 'running', result: null });
    j = job({ skillScore: null });
    await open();
    tab(/^Skills/);
    await inTab().findByText(/Matching your skills/);
    const before = { reads, asked };
    await waitFor(() => expect(asked).toBeGreaterThan(before.asked), { timeout: 3000 });
    expect(reads).toBe(before.reads);
    s = skills();
    await screen.findByRole('group', { name: 'View' }, { timeout: 3000 });
    await waitFor(() => expect(reads).toBeGreaterThan(before.reads));
    const settled = asked;
    await new Promise((r) => setTimeout(r, 2300));
    expect(asked).toBe(settled);
  }, 15_000);

  it('asks for the skills again when the job has a new score', async () => {
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><DetailSheet id={1} onClose={vi.fn()} /></QueryClientProvider>);
    await screen.findByRole('heading', { name: '1 of 5 required skills' });
    s = skills({ result: result([item('APIs', 'match')]) });
    j = job({ scoredAt: '2026-12-25T10:00:00.000Z' });
    await qc.invalidateQueries({ queryKey: ['job', 1] });
    await screen.findByRole('heading', { name: '1 of 1 required skills' });
  });

  it('orders afresh when the tab is opened again', async () => {
    onPut = () => added();
    await openSkills();
    tap(button('I have MCP servers'));
    await waitFor(() => expect(badge('MCP servers').dataset.result).toBe('match'));
    expect(names()[0]).toBe('MCP servers');
    tab(/^Why/);
    tab(/^Skills/);
    await screen.findByRole('group', { name: 'View' });
    expect(names()).toEqual(['AI evals', 'Network access control', 'RAG / retrieval', 'MCP servers', 'APIs', 'Kubernetes']);
  });

  it('closes the box on a second press of the name, and gives focus to the badge when its + has gone', async () => {
    s = skills({ result: result([item('A queue', 'missing', { options: [option('Kafka'), option('RabbitMQ')] })]) });
    onPut = () => { s = skills({ result: result([item('A queue', 'match')]) }); };
    await openSkills();
    const name = within(badge('A queue')).getAllByRole('button')[0];
    const press = () => { fireEvent.pointerDown(name, { button: 0 }); fireEvent.click(name); };
    press();
    await screen.findByRole('dialog', { name: 'A queue' });
    await new Promise((r) => setTimeout(r, 50)); // Radix listens for an outside press from a task after the box is drawn
    press();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'A queue' })).toBeNull());
    button('I have A queue').focus();
    fireEvent.click(button('I have A queue'));
    const box = await screen.findByRole('dialog', { name: 'A queue' });
    fireEvent.click(within(box).getByRole('button', { name: 'I have Kafka' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'I have A queue' })).toBeNull());
    await waitFor(() => expect(badge('A queue').contains(document.activeElement)).toBe(true));
  });

  it('asks for a resume when there is none', async () => {
    s = skills({ reason: 'no resume', result: null });
    j = job({ skillScore: null });
    await open();
    tab(/^Skills/);
    expect(await screen.findByText('Your skills come from your resume.')).toBeTruthy();
    fireEvent.click(button('Add your resume'));
    expect(onResumeOrRule).toHaveBeenCalledWith('#resume h2');
  });

  it.each<[string, Partial<JobDetail>]>([
    ['the match is off', { scoreShare: null }],
    ['the job was never scored', { scoreDetail: null, score: null }],
  ])('has no tab when %s, and asks nothing', async (_, o) => {
    let asked = 0;
    server.use(http.get('*/api/jobs/:id/skills', () => { asked++; return HttpResponse.json(s); }));
    j = job({ skillScore: null, ...o });
    await open();
    expect(screen.queryByRole('tab', { name: /^Skills/ })).toBeNull();
    expect(screen.getByRole('tab', { name: 'Job post' })).toBeTruthy();
    if (o.scoreShare === null) expect(asked).toBe(0);
  });

  it('on a phone has no count on the tab, and Post for Job post', async () => {
    const was = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes('839') || q.includes('840'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
    try {
      await open();
      expect(screen.getByRole('tab', { name: 'Skills' })).toBeTruthy();
      expect(screen.getByRole('tab', { name: 'Post' })).toBeTruthy();
    } finally { window.matchMedia = was; }
  });
});

describe('Why and the skills', () => {
  const why = () => screen.getByTestId('why');
  const inOrder = (...nodes: Element[]) => nodes.slice(1).every((n, i) => !!(nodes[i].compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING));

  it('names what is missing and close between the breakdown and the AI text, and leads to the tab', async () => {
    await open();
    const head = await screen.findByRole('heading', { name: '1 of 5 required skills' });
    expect(inOrder(screen.getByRole('list', { name: 'Score breakdown' }), head, screen.getByText('Fits well.'))).toBe(true);
    const line = (word: string) => within(why()).getByText(word).parentElement!.textContent;
    // Key skills first; a key skill says so.
    expect(line('Missing:')).toBe('Missing: Key skill: MCP servers, Network access control, AI evals');
    expect(line('Close:')).toBe('Close: Key skill: RAG / retrieval');
    fireEvent.click(button('See all skills'));
    expect(screen.getByRole('tab', { name: /^Skills/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('names only required skills', async () => {
    s = skills({ result: result([item('APIs', 'match'), item('Terraform', 'missing', { need: 'nice' }), item('Helm', 'close', { need: 'nice' })]) });
    await open();
    await screen.findByRole('heading', { name: '1 of 1 required skills' });
    expect(within(why()).getByText('Missing:').parentElement!.textContent).toBe('Missing: none');
    expect(within(why()).queryByText('Close:')).toBeNull();
  });

  it('names once each skill you lack where another one is enough, required groups first', async () => {
    const group = (name: string, lack: string[], o: Partial<Item> = {}) => item(name, 'match', { options: [option('Mine', { match: 'yes', by: 'Mine' }), ...lack.map((n) => option(n))], ...o });
    s = skills({ result: result([group('Nice', ['CRDTs', 'GCP'], { need: 'nice', importance: 'core' }), group('Cloud', ['GCP', 'Fly.io']), item('A queue', 'missing', { options: [option('Kafka'), option('RabbitMQ')] })]) });
    await open();
    expect((await within(why()).findByText('Also named, you lack:')).parentElement!.textContent).toBe('Also named, you lack: GCP, Fly.io, CRDTs');
  });

  it('says none when nothing is missing, with your own rating and the note that holds Skills', async () => {
    s = skills({ noTechnology: true, result: result([item('APIs', 'match')], { limit: { by: 'language', name: 'Ruby', quote: 'q', options: [option('Ruby')] } }) });
    j = job({ yourScores: { skills: 8 } });
    await open();
    await screen.findByRole('heading', { name: '1 of 1 required skills' });
    expect(within(why()).getByText('Missing:').parentElement!.textContent).toBe('Missing: none');
    expect(within(why()).queryByText('Close:')).toBeNull();
    expect(within(why()).getByText('Your own rating, 8.0, replaces the match.')).toBeTruthy();
    expect(within(why()).getByText('This post names no technology, only general skills.')).toBeTruthy();
    tap(button('I have this'));
    await waitFor(() => expect(puts).toHaveLength(1));
  });

  it.each([
    ['failed', { reason: 'failed' as const }, "overall, from the AI."],
    ['not matched', { reason: 'not matched' as const }, "overall, from the AI."],
  ])('says the number is the AI\'s when %s, under the box that says why', async (_, o, caption) => {
    s = skills({ ...o, result: null });
    j = job({ score: 5, skillScore: null, skillCounts: null });
    await open();
    await waitFor(() => expect(screen.getByTestId('overall').textContent).toContain(caption));
    expect(inOrder(within(why()).getByRole('button', { name: /Try again|Match my skills/ }), screen.getByRole('list', { name: 'Score breakdown' }))).toBe(true);
    expect(within(why()).queryByRole('heading', { name: /required skills/ })).toBeNull();
  });

  it('keeps the AI\'s own caption while the match only waits, and for your ratings', async () => {
    s = skills({ reason: 'paused', waiting: 'Waiting: Claude paused', result: null });
    j = job({ score: 5, skillScore: null });
    await open();
    await screen.findByText('Waiting: Claude paused');
    expect(screen.getByTestId('overall').textContent).not.toContain('from the AI');
  });

  it('shows your rating\'s own working, not the AI caption, on a failed match', async () => {
    s = skills({ reason: 'failed', result: null });
    j = job({ skillScore: null, yourScores: { level: 9 } });
    await open();
    await screen.findByText(/could not be matched/);
    expect(screen.getByTestId('overall').textContent).not.toContain('from the AI');
  });

  it('says in Why that a post lists no skills', async () => {
    s = skills({ reason: 'no skills listed', result: result([], { score: null }) });
    j = job({ skillScore: null });
    await open();
    expect(await within(why()).findByText("This post lists no skills. This is the AI's score.")).toBeTruthy();
  });

  const rules = { weights: { skills: 5, level: 1, location: 1, pay: 1, culture: 1, bonus_equity: 1 }, share: 80, line: 7 };
  const scored = (ai: ScoreOutput, match: number, mine = {}) => {
    const e = overall(ai, mine, rules, match);
    return job({ scoreDetail: ai, scoreWeights: rules.weights, score: e.score, skillScore: match, yourScores: mine });
  };

  it('says a broken rule holds the score at 2', async () => {
    j = scored({ ...AI, dealbreakersHit: ['on-call'] }, 9);
    await open();
    expect(screen.getByText('Score held at 2: it breaks one of your rules.')).toBeTruthy();
  });

  it('says only the rule where a rule and low pay both keep it down', async () => {
    j = scored({ ...AI, dealbreakersHit: ['on-call'], breakdown: { skills: 3, level: 6, culture: 6, pay: 3, location: 10 } }, 9.5);
    await open();
    expect(screen.getByText('Score held at 2: it breaks one of your rules.')).toBeTruthy();
    expect(screen.queryByText(/Kept under your line/)).toBeNull();
  });

  it('does not say a second time that a broken rule caps it, and keeps what a learned rule says', async () => {
    j = scored({ ...AI, dealbreakersHit: ['on-call', 'Post title says rule-hit'], learnedHits: [{ text: 'Post title says rule-hit' }] } as never, 9);
    await open();
    expect(screen.getByText('Score held at 2: it breaks one of your rules.')).toBeTruthy();
    expect(screen.queryByText(/^Dealbreaker hit/)).toBeNull();
    expect(screen.getByText('Learned rule hit: Post title says rule-hit. The score is capped at 2.')).toBeTruthy();
  });

  it.each([
    ['no match', { skillScore: null }],
    ['a post not read, so no breakdown', { parse: null }],
  ])('keeps the rule\'s line where the held note is not shown: %s', async (_, o) => {
    j = { ...scored({ ...AI, dealbreakersHit: ['on-call'] }, 9), ...o };
    await open();
    expect(screen.getByText('Dealbreaker hit: on-call. The score is capped at 2.')).toBeTruthy();
  });

  it.each([
    ['pay', { pay: 3, location: 10 }, {}, 'Kept under your line of 7: pay is 3.0.'],
    ['location', { pay: 10, location: 2 }, {}, 'Kept under your line of 7: location is 2.0.'],
    ['pay', { pay: 9, location: 10 }, { pay: 1 }, 'Kept under your line of 7: pay is 1.0.'],
  ])('says %s keeps it under your line', async (_, breakdown, mine, words) => {
    // Just under the line by the AI's own numbers, over it by the match.
    j = scored({ ...AI, breakdown: { skills: 3, level: 6, culture: 6, ...breakdown } }, 9.5, mine);
    await open();
    expect(screen.getByText(words)).toBeTruthy();
    expect(screen.queryByText(/held at 2/)).toBeNull();
  });
});
