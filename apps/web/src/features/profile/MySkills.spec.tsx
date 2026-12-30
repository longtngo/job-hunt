import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { effectiveSkills, skillKey, type ListSkill, type SkillEdits, type SkillsData } from '@jh/shared';
import { toast } from '@/lib/messages';
import { server } from '../../test/setup';
import { renderWithClient, testQueryClient } from '../../test/fixtures';
import { MySkills } from './MySkills';

vi.mock('@/lib/messages', async (orig) => (await import('../../test/toasts')).recorded(orig));

const YEAR = new Date().getFullYear();
const listed = (name: string, o: Partial<ListSkill> = {}): ListSkill => ({ name, kind: 'language', lastYear: YEAR, platform: null, from: 'role', evidence: '', ...o });

/** What the server holds. A test changes these before it opens the page. */
let list: ListSkill[];
let edits: SkillEdits;
let windowYears: number;
let about: SkillsData['list'];
let paused: boolean;
let mode: 'on' | 'off';
let auto: { autoResume: boolean; autoLinkedin: boolean };
let gets: number;
let puts: { edits?: Record<string, unknown>; window?: number }[];
let reads: number;
let onPut: () => Promise<Response | void> | Response | void;

const data = (): SkillsData => ({
  skills: effectiveSkills(list, edits, { window: windowYears, year: YEAR }),
  settings: { window: windowYears, share: 80, mode, ...auto },
  list: about,
  matches: { none: 0, queued: 0, running: 0, done: 0, failed: 0 },
  lastError: null,
  paused,
});
/** The server's own rule for an edit, as far as these tests need it. */
function apply(body: (typeof puts)[number]) {
  if (body.window !== undefined) windowYears = body.window;
  for (const [name, edit] of Object.entries(body.edits ?? {}) as [string, SkillEdits[string] | null][]) {
    const key = skillKey(name);
    if (!edit) { delete edits[key]; continue; }
    const listKind = list.find((s) => skillKey(s.name) === key)?.kind;
    const prior = listKind ? undefined : edits[key];
    const kept = listKind ?? (edit.kind ? undefined : prior?.listKind);
    edits[key] = { ...(prior?.kind && { kind: prior.kind }), ...(kept && { listKind: kept }), ...edit, name };
  }
}

const LIST = () => [
  listed('TypeScript'),
  listed('C#', { lastYear: null }),
  listed('Sequelize', { kind: 'database', lastYear: 2015 }),
  listed('React', { kind: 'framework' }),
  listed('Git', { kind: 'tool', lastYear: null }),
  listed('Express', { kind: 'framework', lastYear: null, platform: 'TypeScript' }),
];

// What holds the browser's reload question outlives a test's app: it is let go after each.
const held = vi.hoisted(() => new Set<string>());
vi.mock('./leave', async (orig) => {
  const m = await orig<typeof import('./leave')>();
  return { ...m, holdUnload: (key: string, on: boolean) => { if (on) held.add(key); else held.delete(key); m.holdUnload(key, on); } };
});
afterEach(async () => { const { holdUnload } = await import('./leave'); for (const key of [...held]) holdUnload(key, false); });

beforeEach(() => {
  localStorage.clear();
  vi.mocked(toast).mockClear();
  vi.mocked(toast.error).mockClear();
  list = LIST();
  edits = {};
  windowYears = 5;
  about = { state: 'done', error: null, current: true, madeAt: '2026-12-23T12:00:00.000Z', changed: [], sources: { resume: true, linkedin: true }, canStop: false, held: null, change: null };
  paused = false;
  mode = 'on';
  auto = { autoResume: true, autoLinkedin: true };
  gets = 0;
  puts = [];
  reads = 0;
  onPut = () => undefined;
  server.use(
    http.get('*/api/skills', () => { gets++; return HttpResponse.json(data()); }),
    http.put('*/api/skills', async ({ request }) => {
      const body = (await request.json()) as (typeof puts)[number];
      puts.push(body);
      const refused = await onPut();
      if (refused) return refused;
      for (const [name, edit] of Object.entries(body.edits ?? {}) as [string, SkillEdits[string] | null][]) {
        const key = skillKey(name);
        if (edit && !edit.kind && !list.some((s) => skillKey(s.name) === key) && !edits[key]?.kind && !edits[key]?.listKind) {
          return HttpResponse.json({ message: `"${name}" is not in the list: give it a kind to add it` }, { status: 400 });
        }
      }
      apply(body);
      return HttpResponse.json(data());
    }),
    http.post('*/api/skills/read', () => { reads++; about = { ...about, state: 'none', error: null }; return HttpResponse.json(data(), { status: 202 }); }),
  );
});

// An Undo follows its row for a second: a typed key ends that, so it cannot move focus in the next test.
afterEach(() => { document.dispatchEvent(new Event('input')); });

const onResume = vi.fn();
const open = async () => {
  const r = renderWithClient(<MySkills onResume={onResume} />);
  await screen.findByRole('button', { name: /^See all|Add your resume/ });
  return r;
};
const section = (title: string) => screen.queryByRole('button', { name: new RegExp(`^${title}`), expanded: true })?.closest('section') ?? screen.queryByRole('button', { name: new RegExp(`^${title}`), expanded: false })?.closest('section') ?? null;
const names = (el: Element | null) => [...(el?.querySelectorAll('[data-skill] > span') ?? [])].map((s) => s.firstChild!.textContent);
const count = (title: string) => section(title)!.querySelector('h2 span:last-child')!.textContent;
const counts = (name: string) => screen.getByRole<HTMLSelectElement>('combobox', { name: `How ${name} counts` });
const row = (name: string) => counts(name).closest<HTMLElement>('[data-skill]')!;
const rowName = (name: string) => row(name).querySelector('[data-name]');
const choose = (name: string, value: 'now' | 'old' | 'no') => fireEvent.change(counts(name), { target: { value } });
const said = () => vi.mocked(toast).mock.calls.map(([t]) => t);
const failures = () => vi.mocked(toast.error).mock.calls.map(([t]) => t);
const sent = (n = 1) => waitFor(() => expect(puts).toHaveLength(n));
/** The Undo of the `n`th thing said, the newest by default. */
const undo = async (n = -1) => { await act(() => vi.mocked(toast).mock.calls.filter(([, o]) => o?.undo).at(n)![1]!.undo!.run()); };
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('My skills', () => {
  it('draws the sections in order with their counts, and says why each skill counts as it does', async () => {
    await open();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['My skills', 'Languages that count1', 'Half or off2', 'Older skills']);
    expect(names(section('Languages that count'))).toEqual(['TypeScript']);
    expect(names(section('Half or off'))).toEqual(['C#', 'Sequelize']);
    expect(row('TypeScript').textContent).toContain(`Used ${YEAR}`);
    expect(row('C#').textContent).toContain('No job on your resume uses it, counts half');
    expect(row('Sequelize').textContent).toContain('Last used 2015, counts half');
    expect(screen.queryByText('yours')).toBeNull();
    expect(screen.getByRole('button', { name: 'See all 6 skills' })).toBeTruthy();
    expect(screen.getByText('Missing a job\'s main language holds skills at 4.')).toBeTruthy();
  });

  it('shows what you added first, only when there is some, with the years left out of its count', async () => {
    edits = { rust: { name: 'Rust', kind: 'language', counts: 'always' }, git: { name: 'Git', listKind: 'tool', counts: 'never' } };
    await open();
    expect(screen.getAllByRole('heading', { level: 2 })[1].textContent).toBe('You added1');
    expect(names(section('You added'))).toEqual(['Rust']);
    expect(names(section('Languages that count'))).toEqual(['TypeScript']);
    expect(names(section('Half or off'))).toEqual(['C#', 'Sequelize', 'Git']);
    expect(row('Git').textContent).toContain('yours');
    expect(row('Git').textContent).toContain('You turned it off');
    expect(row('Rust').textContent).toContain('You added it');
  });

  it('keeps a row where it was after its choice, until the page is left', async () => {
    const first = await open();
    choose('TypeScript', 'no');
    await waitFor(() => expect(row('TypeScript').textContent).toContain('You turned it off'));
    expect(names(section('Languages that count'))).toEqual(['TypeScript']);
    choose('C#', 'now');
    await waitFor(() => expect(row('C#').textContent).toContain('You chose full'));
    expect(names(section('Half or off'))).toEqual(['C#', 'Sequelize']);
    first.unmount();
    await open();
    expect(names(section('Languages that count'))).toEqual(['C#']);
    // Express stands on TypeScript, which is off now.
    expect(names(section('Half or off'))).toEqual(['TypeScript', 'Sequelize', 'Express']);
  });

  it.each([
    ['Sequelize', 'now', { counts: 'always' }, 'Saved: Sequelize counts in full'],
    ['TypeScript', 'old', { counts: 'half' }, 'Saved: TypeScript counts half'],
    ['TypeScript', 'no', { counts: 'never' }, 'Saved: TypeScript is off'],
  ] as const)('%s set to %s sends %j and Undo puts the list back', async (name, value, edit, message) => {
    await open();
    choose(name, value);
    await waitFor(() => expect(said()).toEqual([message]));
    expect(puts).toEqual([{ edits: { [name]: edit } }]);
    expect(counts(name).value).toBe(value);
    await undo();
    expect(puts[1]).toEqual({ edits: { [name]: null } });
    await waitFor(() => expect(counts(name).value).not.toBe(value));
    // Back on the row's name, never a control.
    await waitFor(() => expect(document.activeElement).toBe(rowName(name)));
  });

  it.each([
    ['a listed skill back to the list\'s own state', { typescript: { name: 'TypeScript', listKind: 'language', counts: 'never' } }, 'TypeScript', 'now', null],
    ['an old skill back to half', { sequelize: { name: 'Sequelize', listKind: 'database', counts: 'always' } }, 'Sequelize', 'old', null],
    ['one behind a platform, met through it', { express: { name: 'Express', listKind: 'framework', counts: 'half' } }, 'Express', 'now', null],
    ['one behind a platform you turned off', { typescript: { name: 'TypeScript', listKind: 'language', counts: 'never' }, express: { name: 'Express', listKind: 'framework', counts: 'always' } }, 'Express', 'no', null],
    ['with a year of yours, the list state reached by it', { sequelize: { name: 'Sequelize', listKind: 'database', lastYear: YEAR, counts: 'never' } }, 'Sequelize', 'now', { lastYear: YEAR }],
    ['with a year of yours, another state', { sequelize: { name: 'Sequelize', listKind: 'database', lastYear: YEAR } }, 'Sequelize', 'old', { lastYear: YEAR, counts: 'half' }],
    ['a skill you added, to full', { rust: { name: 'Rust', kind: 'language', counts: 'half' } }, 'Rust', 'now', { kind: 'language' }],
  ] as const)('%s sends the smallest edit', async (_case, before, name, value, edit) => {
    edits = structuredClone(before) as unknown as SkillEdits;
    await open();
    if (!screen.queryByRole('combobox', { name: `How ${name} counts` })) press(/^See all/);
    const framework = screen.queryByRole('button', { name: /^Frameworks/, expanded: false });
    if (framework) fireEvent.click(framework);
    const database = screen.queryByRole('button', { name: /^Databases/, expanded: false });
    if (database) fireEvent.click(database);
    choose(name, value);
    await sent();
    expect(puts).toEqual([{ edits: { [name]: edit } }]);
  });

  it('takes the last of two fast choices, and each Undo restores the state before its own', async () => {
    let go!: () => void;
    const gate = new Promise<void>((r) => { go = r; });
    onPut = () => (puts.length === 1 ? gate : undefined);
    await open();
    choose('TypeScript', 'old');
    expect(counts('TypeScript').value).toBe('old');
    choose('TypeScript', 'no');
    expect(counts('TypeScript').value).toBe('no');
    await sent();
    go();
    await waitFor(() => expect(said()).toEqual(['Saved: TypeScript counts half', 'Saved: TypeScript is off']));
    await waitFor(() => expect(counts('TypeScript').value).toBe('no'));
    await undo(1);
    expect(puts.at(-1)).toEqual({ edits: { TypeScript: { counts: 'half' } } });
    await waitFor(() => expect(counts('TypeScript').value).toBe('old'));
    await undo(0);
    expect(puts.at(-1)).toEqual({ edits: { TypeScript: null } });
    await waitFor(() => expect(counts('TypeScript').value).toBe('now'));
  });

  it('keeps the newest choice on show while an older save lands', async () => {
    let go!: () => void;
    const gate = new Promise<void>((r) => { go = r; });
    onPut = () => (puts.length === 2 ? gate : undefined);
    await open();
    choose('TypeScript', 'old');
    choose('TypeScript', 'no');
    await sent(2);
    await waitFor(() => expect(row('TypeScript').textContent).toContain('You chose half'));
    expect(counts('TypeScript').value).toBe('no');
    go();
    await waitFor(() => expect(row('TypeScript').textContent).toContain('You turned it off'));
  });

  it('puts a choice back when its save fails, on its row only, and Try again sends it again', async () => {
    onPut = () => (puts.length === 1 ? HttpResponse.json({ message: 'Disk full' }, { status: 500 }) : undefined);
    await open();
    choose('TypeScript', 'no');
    choose('C#', 'now');
    await waitFor(() => expect(failures()).toEqual(["Couldn't save that skill. Disk full"]));
    await waitFor(() => expect(counts('TypeScript').value).toBe('now'));
    await waitFor(() => expect(row('C#').textContent).toContain('You chose full'));
    act(() => vi.mocked(toast.error).mock.calls[0][1]!.action!.onClick());
    await waitFor(() => expect(row('TypeScript').textContent).toContain('You turned it off'));
    expect(puts[2]).toEqual({ edits: { TypeScript: { counts: 'never' } } });
  });

  it('edits the year and kind from the pencil, refusing a year out of range, and keeps what counts', async () => {
    edits = { sequelize: { name: 'Sequelize', listKind: 'database', counts: 'half' } };
    await open();
    press('Edit Sequelize');
    const year = screen.getByLabelText<HTMLInputElement>('Last used, year');
    expect(year.value).toBe('2015');
    expect(document.activeElement).toBe(year);
    for (const wrong of ['1969', String(YEAR + 1), '2e3', '201']) {
      fireEvent.change(year, { target: { value: wrong } });
      press('Save');
      expect(screen.getByRole('alert').textContent).toBe(`Enter a year from 1970 to ${YEAR}.`);
      expect(document.activeElement).toBe(year);
    }
    expect(puts).toEqual([]);
    fireEvent.change(year, { target: { value: '1970' } });
    type('Kind', 'tool');
    press('Save');
    await waitFor(() => expect(said()).toEqual(['Saved: Sequelize']));
    expect(puts).toEqual([{ edits: { Sequelize: { counts: 'half', lastYear: 1970, kind: 'tool' } } }]);
    await waitFor(() => expect(screen.queryByLabelText('Last used, year')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(rowName('Sequelize')));
    await undo();
    expect(puts[1]).toEqual({ edits: { Sequelize: { counts: 'half' } } });
    expect(edits.sequelize).toEqual({ name: 'Sequelize', listKind: 'database', counts: 'half' });
  });

  it('closes an unchanged or cancelled edit with nothing sent; only Cancel drops what was typed', async () => {
    await open();
    press('Edit TypeScript');
    press('Save');
    await waitFor(() => expect(screen.queryByLabelText('Last used, year')).toBeNull());
    press('Edit TypeScript');
    type('Last used, year', '19');
    press('Cancel');
    expect(screen.queryByLabelText('Last used, year')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit TypeScript' }));
    const year = () => screen.getByLabelText<HTMLInputElement>('Last used, year');
    press('Edit TypeScript');
    expect(year().value).toBe(String(YEAR));
    // Escape, the same pencil and another pencil shut the form and keep the words.
    type('Last used, year', '2001');
    fireEvent.keyDown(year(), { key: 'Escape' });
    expect(screen.queryByLabelText('Last used, year')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit TypeScript' }));
    press('Edit TypeScript');
    expect(year().value).toBe('2001');
    press('Edit TypeScript');
    press('Edit TypeScript');
    expect(year().value).toBe('2001');
    press('Edit Sequelize');
    press('Edit TypeScript');
    expect(year().value).toBe('2001');
    expect(puts).toEqual([]);
  });

  /** The page over one client, so what was typed stays with the app while the page is away. */
  const kept = () => {
    const qc = testQueryClient();
    const shown = async () => { const r = render(<QueryClientProvider client={qc}><MySkills onResume={onResume} /></QueryClientProvider>); await screen.findByRole('button', { name: /^See all|^My skills$/ }); return r; };
    return { qc, shown, reread: () => act(() => qc.invalidateQueries({ queryKey: ['skills'] })) };
  };
  const asksBeforeReload = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const value = (label: string) => screen.getByLabelText<HTMLInputElement>(label).value;
  const escape = (label: string) => fireEvent.keyDown(screen.getByLabelText(label), { key: 'Escape' });
  const title = (name: string) => screen.queryByRole('heading', { name });

  it('keeps a name from the search through Escape when only the kind was changed, asking nothing before a reload', async () => {
    const { shown } = kept();
    await shown();
    press(/^See all/);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Terraform' } });
    press(/^Add .*Terraform/);
    expect(value('Skill')).toBe('Terraform');
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'tool' } });
    expect(asksBeforeReload()).toBe(false);
    escape('Skill');
    press('Add new skill');
    expect([value('Skill'), value('Kind')]).toEqual(['Terraform', 'tool']);
    expect(asksBeforeReload()).toBe(false);
    type('Skill', 'Terraform Cloud');
    expect(asksBeforeReload()).toBe(true);
    press('Cancel');
    expect(asksBeforeReload()).toBe(false);
    press('Add new skill');
    expect([value('Skill'), value('Kind')]).toEqual(['', 'language']);
  });

  it('a new name from the search takes the place of the kept one, which does not come back', async () => {
    const { shown } = kept();
    await shown();
    press(/^See all/);
    const search = (words: string) => { fireEvent.change(screen.getByRole('searchbox'), { target: { value: words } }); press(new RegExp(`^Add .*${words}`)); };
    search('Terraform');
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'tool' } });
    search('Ansible');
    expect([value('Skill'), value('Kind')]).toEqual(['Ansible', 'language']);
    escape('Skill');
    press('Add new skill');
    expect(value('Skill')).toBe('');
  });

  it('has nothing left of a name from the search once it is added', async () => {
    const { shown } = kept();
    await shown();
    press(/^See all/);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Terraform' } });
    press(/^Add .*Terraform/);
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'tool' } });
    press('Add');
    await waitFor(() => expect(screen.queryByLabelText('Skill')).toBeNull());
    press('Add new skill');
    expect([value('Skill'), value('Kind')]).toEqual(['', 'language']);
  });

  it('brings an open form back after the page was away; a shut one stays shut with its words; Cancel drops them', async () => {
    const { shown } = kept();
    let view = await shown();
    press('Add new skill');
    type('Skill', 'Zi');
    press('Edit TypeScript');
    type('Last used, year', '20');
    view.unmount();
    view = await shown();
    expect(value('Skill')).toBe('Zi');
    expect(value('Last used, year')).toBe('20');
    escape('Skill');
    expect(screen.queryByLabelText('Skill')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add new skill' }));
    press('Cancel');
    view.unmount();
    view = await shown();
    expect(screen.queryByLabelText('Skill')).toBeNull();
    expect(screen.queryByLabelText('Last used, year')).toBeNull();
    press('Add new skill');
    expect(value('Skill')).toBe('Zi');
    // The button and the other view shut it too, and keep it.
    press('Add new skill');
    press('Add new skill');
    expect(value('Skill')).toBe('Zi');
    press(/^See all/);
    press('My skills');
    expect(screen.queryByLabelText('Skill')).toBeNull();
    press('Add new skill');
    expect(value('Skill')).toBe('Zi');
    expect(asksBeforeReload()).toBe(true);
    press('Cancel');
    expect(asksBeforeReload()).toBe(false);
  });

  it('opens All skills, the group unfolded, for a form whose row the short page does not have', async () => {
    localStorage.setItem('jh-skill-folds', JSON.stringify({ 'kind-framework': true }));
    const { shown } = kept();
    const view = await shown();
    press(/^See all/);
    press(/^Frameworks/);
    press('Edit React');
    type('Last used, year', '2003');
    press(/^Frameworks/); // folded again: coming back has to unfold it
    view.unmount();
    await shown();
    await waitFor(() => expect(title('All skills')).toBeTruthy());
    expect(value('Last used, year')).toBe('2003');
    press('Cancel');
  });

  it('unfolds the short page\'s section of a form that comes back', async () => {
    const { shown } = kept();
    const view = await shown();
    press('Edit Sequelize');
    type('Last used, year', '2003');
    press(/^Half or off/);
    view.unmount();
    await shown();
    await waitFor(() => expect(value('Last used, year')).toBe('2003'));
    expect(title('All skills')).toBeNull();
    press('Cancel');
  });

  it('drops the words for a skill that a new list no longer has, open or shut, with no question left', async () => {
    const { shown, reread } = kept();
    const view = await shown();
    press('Edit Sequelize');
    type('Last used, year', '2003');
    press('Edit TypeScript'); // Sequelize's is shut now
    type('Last used, year', '2004');
    view.unmount();
    expect(asksBeforeReload()).toBe(true);
    list = LIST().filter((x) => x.name !== 'Sequelize' && x.name !== 'TypeScript');
    await reread();
    await shown();
    await waitFor(() => expect(asksBeforeReload()).toBe(false));
    expect(screen.queryByLabelText('Last used, year')).toBeNull();
  });

  it('says a skill went while its form is open, keeps the typed year, and sends nothing', async () => {
    const { shown, reread } = kept();
    await shown();
    press('Edit Sequelize');
    type('Last used, year', '2003');
    list = LIST().filter((x) => x.name !== 'Sequelize');
    await reread();
    expect((await screen.findByRole('alert')).textContent).toBe('Sequelize is no longer on your list.');
    expect(value('Last used, year')).toBe('2003');
    press('Save');
    await new Promise((r) => setTimeout(r, 100));
    expect(value('Last used, year')).toBe('2003');
    expect(screen.getByRole('alert').textContent).toBe('Sequelize is no longer on your list.');
    expect(puts).toEqual([]);
    expect(failures()).toEqual([]); // the form says it already
    expect(asksBeforeReload()).toBe(true); // the year is still on screen
    press('Cancel');
    expect(screen.queryByRole('combobox', { name: 'How Sequelize counts' })).toBeNull();
    expect(asksBeforeReload()).toBe(false);
  });

  it.each([
    ['Escape', () => escape('Last used, year')],
    ['another pencil', () => press('Edit C#')],
    ['All skills', () => press(/^See all/)],
  ])('keeps no words for a skill that went once its form is left by %s', async (_case, leaveIt) => {
    const { shown, reread } = kept();
    await shown();
    press(/^Half or off/);
    press(/^Half or off/);
    press('Edit Sequelize');
    type('Last used, year', '2003');
    list = LIST().filter((x) => x.name !== 'Sequelize');
    await reread();
    await screen.findByRole('alert');
    leaveIt();
    expect(asksBeforeReload()).toBe(false);
  });

  it.each([
    ['a choice', () => choose('Sequelize', 'no')],
    ['its form saved', () => { press('Save'); }],
  ])('says a skill went when it is pressed before the page knew: %s', async (_case, pressIt) => {
    await open();
    press('Edit Sequelize');
    type('Last used, year', '2003');
    list = LIST().filter((x) => x.name !== 'Sequelize');
    pressIt();
    await waitFor(() => expect(failures()).toEqual(['Sequelize is no longer on your list.']));
    expect(puts).toEqual([]);
    expect(value('Last used, year')).toBe('2003');
    press('Cancel');
  });

  it('gives back an edit of a skill that has left the list, with its kind', async () => {
    edits = { typescript: { name: 'TypeScript', listKind: 'language', lastYear: 2001 } };
    await open();
    press('Edit TypeScript');
    press('Undo my changes');
    await waitFor(() => expect(said()).toEqual(['Saved: TypeScript is as on your resume']));
    list = LIST().filter((x) => x.name !== 'TypeScript');
    await undo();
    expect(puts.at(-1)).toEqual({ edits: { TypeScript: { lastYear: 2001, kind: 'language' } } });
    expect(edits.typescript).toMatchObject({ lastYear: 2001, kind: 'language' });
  });

  it('knows a skill named like a part of every object', async () => {
    list = [...LIST(), listed('constructor', { lastYear: 2001 })];
    await open();
    expect(counts('constructor').value).toBe('old');
  });

  it('cuts a long search to the 80 letters a name can have, and says so', async () => {
    await open();
    press(/^See all/);
    type('Find a skill', 'x'.repeat(95));
    press(`Add ${'x'.repeat(95)}`);
    expect(value('Skill')).toBe('x'.repeat(80));
    expect(screen.getByRole('alert').textContent).toBe('A skill name has at most 80 letters.');
    type('Skill', 'x'.repeat(79));
    expect(screen.queryByRole('alert')).toBeNull();
    press('Cancel');
    type('Find a skill', 'y'.repeat(80));
    press(`Add ${'y'.repeat(80)}`);
    expect(screen.queryByRole('alert')).toBeNull();
    press('Cancel');
  });

  it.each([
    ['with the words of the hold', 'Claude is out of quota until 5 pm.', 'Claude is out of quota until 5 pm.'],
    ['with no words of its own', null, 'Waiting: Claude paused'],
  ])('a list waiting on a pause says so, %s, never how long it takes', async (_case, error, words_) => {
    paused = true;
    about = { ...about, state: 'none', error };
    await open();
    expect(words()).toEqual(['Skills from your resume and LinkedIn profile', words_]);
    expect(box().querySelector('.animate-spin')).toBeNull();
    expect(within(box()).queryByRole('button')).toBeNull();
  });

  it('a first list waiting on a pause shows no loading bars', async () => {
    paused = true;
    about = { ...about, state: 'none' };
    list = [];
    renderWithClient(<MySkills onResume={onResume} />);
    expect(await screen.findByText('None yet.')).toBeTruthy();
  });

  it.each([
    ['resume', { autoResume: false }, 1],
    ['linkedin', { autoLinkedin: false }, 1],
    ['resume', { autoLinkedin: false }, 2],
  ] as const)('a changed %s with the switches %j is asked for %i time(s) in 2.5 s', async (source, off, asked) => {
    about = { ...about, changed: [source] };
    auto = { ...auto, ...off };
    await open();
    await act(() => new Promise((r) => setTimeout(r, 2500)));
    expect(gets).toBe(asked);
  });

  it('sends nothing for a skill that was removed meanwhile, by a choice or an edit, and leaves the others', async () => {
    edits = { rust: { name: 'Rust', kind: 'language', counts: 'always' } };
    await open();
    press('Edit Rust');
    type('Last used, year', '2020');
    delete edits.rust;
    press('Save');
    await waitFor(() => expect(failures()).toEqual(['Rust is no longer on your list.']));
    press('Cancel');
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'How Rust counts' })).toBeNull());
    vi.mocked(toast.error).mockClear();
    edits = { rust: { name: 'Rust', kind: 'language', counts: 'always' } };
    list = LIST().filter((x) => x.name !== 'React');
    choose('TypeScript', 'no');
    await sent();
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'How Rust counts' })).toBeTruthy());
    delete edits.rust;
    counts('Rust').focus();
    choose('Rust', 'no');
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'How Rust counts' })).toBeNull());
    // Its row goes with the answer: the title takes focus, not nothing.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'My skills' })));
    expect(puts).toEqual([{ edits: { TypeScript: { counts: 'never' } } }]);
    expect(failures()).toEqual(['Rust is no longer on your list.']);
  });

  it('Undo my changes drops the edit, and only an edited skill offers it', async () => {
    edits = { typescript: { name: 'TypeScript', listKind: 'language', lastYear: 2001 } };
    await open();
    press('Edit Sequelize');
    expect(screen.queryByRole('button', { name: /Undo my changes|Remove/ })).toBeNull();
    press('Edit TypeScript');
    press('Undo my changes');
    await waitFor(() => expect(said()).toEqual(['Saved: TypeScript is as on your resume']));
    expect(puts).toEqual([{ edits: { TypeScript: null } }]);
    await undo();
    expect(puts[1]).toEqual({ edits: { TypeScript: { lastYear: 2001 } } });
  });

  it.each([
    ['with its own kind', { name: 'Rust', kind: 'language' as const, counts: 'half' as const }],
    ['kept from a list that dropped it', { name: 'Rust', listKind: 'language' as const, counts: 'half' as const }],
  ])('Remove takes away a skill you added, %s, and Undo brings it back', async (_case, edit) => {
    edits = { rust: edit };
    await open();
    press('Edit Rust');
    press('Remove');
    await waitFor(() => expect(said()).toEqual(['Rust removed from My skills.']));
    expect(puts).toEqual([{ edits: { Rust: null } }]);
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'How Rust counts' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'My skills' })));
    await undo();
    expect(puts[1]).toEqual({ edits: { Rust: { kind: 'language', counts: 'half' } } });
    await waitFor(() => expect(counts('Rust').value).toBe('old'));
    await waitFor(() => expect(document.activeElement).toBe(rowName('Rust')));
  });

  it('adds a skill, which is under You added at once, and Undo removes it', async () => {
    await open();
    press('Add new skill');
    const name = screen.getByLabelText<HTMLInputElement>('Skill');
    expect(document.activeElement).toBe(name);
    expect(name.maxLength).toBe(80);
    press('Add');
    expect(screen.getByRole('alert').textContent).toBe('Enter the name of a skill.');
    type('Skill', '  Type script.js ');
    type('Skill', ' typescript ');
    press('Add');
    expect(screen.getByRole('alert').textContent).toBe('typescript is already on your list.');
    expect(puts).toEqual([]);
    type('Skill', ' Golang $| [*-x ');
    type('Kind', 'tool');
    press('Add');
    await waitFor(() => expect(said()).toEqual(['Saved: Golang $| [*-x counts']));
    expect(puts).toEqual([{ edits: { 'Golang $| [*-x': { kind: 'tool', counts: 'always' } } }]);
    await waitFor(() => expect(names(section('You added'))).toEqual(['Golang $| [*-x']));
    expect(screen.queryByLabelText('Skill')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(rowName('Golang $| [*-x')));
    await undo();
    expect(puts[1]).toEqual({ edits: { 'Golang $| [*-x': null } });
    await waitFor(() => expect(section('You added')).toBeNull());
  });

  it('keeps what was typed when an add fails, and unfolds You added when it lands', async () => {
    edits = { rust: { name: 'Rust', kind: 'language', counts: 'always' } };
    localStorage.setItem('jh-skill-folds', JSON.stringify({ mine: true }));
    onPut = () => (puts.length === 1 ? HttpResponse.json({ message: 'Disk full' }, { status: 500 }) : undefined);
    await open();
    expect(screen.queryByRole('combobox', { name: 'How Rust counts' })).toBeNull();
    press('Add new skill');
    type('Skill', 'Zig');
    press('Add');
    press('Add'); // out: ignored
    await waitFor(() => expect(failures()).toEqual(["Couldn't save that skill. Disk full"]));
    expect(vi.mocked(toast.error).mock.calls[0][1]!.action).toBeUndefined();
    expect(screen.getByLabelText<HTMLInputElement>('Skill').value).toBe('Zig');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add' }).getAttribute('aria-disabled')).toBeNull());
    press('Add');
    await waitFor(() => expect(names(section('You added'))).toEqual(['Rust', 'Zig']));
    expect(puts).toHaveLength(2);
  });

  it.each([['Add new skill', 'Skill', 'Zig', 'Add'], ['Edit TypeScript', 'Last used, year', '2001', 'Save']])('while the save of %s is out, Escape shuts nothing and the kind stays', async (opener, label, typed, send) => {
    let release!: () => void;
    onPut = () => new Promise<void>((r) => { release = r; });
    await open();
    press(opener);
    type(label, typed);
    press(send);
    await sent();
    fireEvent.keyDown(screen.getByLabelText(label), { key: 'Escape' });
    expect(screen.queryByLabelText(label)).not.toBeNull();
    type('Kind', 'tool');
    expect(screen.getByLabelText<HTMLSelectElement>('Kind').value).toBe('language');
    release();
    await waitFor(() => expect(screen.queryByLabelText(label)).toBeNull());
  });

  it('does not write over a skill that came meanwhile', async () => {
    await open();
    press('Add new skill');
    edits = { zig: { name: 'Zig', kind: 'language', counts: 'half' } };
    type('Skill', 'zig');
    press('Add');
    await waitFor(() => expect(failures()).toEqual(['zig is already on your list.']));
    expect(puts).toEqual([]);
  });

  it('saves the years a skill stays current, sorts the rows again, and Undo puts the years back', async () => {
    windowYears = 7;
    await open();
    const select = screen.getByRole<HTMLSelectElement>('combobox', { name: /^Years a skill stays current/ });
    expect(select.value).toBe('7');
    fireEvent.change(select, { target: { value: '15' } });
    expect(select.value).toBe('15');
    await waitFor(() => expect(said()).toEqual(['Saved: 15 years']));
    expect(puts).toEqual([{ window: 15 }]);
    await waitFor(() => expect(names(section('Half or off'))).toEqual(['C#']));
    await undo();
    expect(puts[1]).toEqual({ window: 7 });
  });

  it('Undo leaves the years another window has changed since, and says so', async () => {
    await open();
    fireEvent.change(screen.getByRole('combobox', { name: /^Years a skill stays current/ }), { target: { value: '15' } });
    await waitFor(() => expect(said()).toHaveLength(1));
    windowYears = 3;
    const { undo: offered } = vi.mocked(toast).mock.calls.at(-1)![1] as { undo: { run: () => Promise<unknown> } };
    await act(async () => expect(await offered.run()).toBe('Changed since, so nothing was undone.'));
    expect(puts).toEqual([{ window: 15 }]);
    expect(windowYears).toBe(3);
  });

  it('shows a number of years that is not among the choices, and one year in words', async () => {
    windowYears = 9;
    await open();
    const select = screen.getByRole<HTMLSelectElement>('combobox', { name: /^Years a skill stays current/ });
    expect(select.value).toBe('9');
    expect([...select.options].map((o) => o.textContent).slice(0, 2)).toEqual(['1 year', '2 years']);
  });

  it('says the years could not be saved and puts them back', async () => {
    onPut = () => HttpResponse.json({ message: 'Disk full' }, { status: 500 });
    await open();
    const select = screen.getByRole<HTMLSelectElement>('combobox', { name: /^Years a skill stays current/ });
    fireEvent.change(select, { target: { value: '1' } });
    await waitFor(() => expect(failures()).toEqual(["Couldn't save Years a skill stays current. Disk full"]));
    await waitFor(() => expect(select.value).toBe('5'));
  });

  it('draws one row for a name the list has twice', async () => {
    list = [...LIST(), listed('React', { kind: 'framework' })];
    await open();
    expect(screen.getByRole('button', { name: 'See all 6 skills' })).toBeTruthy();
    press(/^See all/);
    press(/^Frameworks/);
    expect(screen.getAllByRole('combobox', { name: 'How React counts' })).toHaveLength(1);
  });

  it('remembers a folded section', async () => {
    const first = await open();
    press(/^Half or off/);
    expect(screen.queryByRole('combobox', { name: 'How C# counts' })).toBeNull();
    first.unmount();
    await open();
    expect(screen.queryByRole('combobox', { name: 'How C# counts' })).toBeNull();
  });

  const box = () => document.querySelector<HTMLElement>('[data-source]')!;
  const words = () => [...box().querySelectorAll('p')].map((p) => p.textContent);
  const made = 'Read Dec 23. Your own changes stay.';

  it.each([
    ['as made', {}, ['Skills from your resume and LinkedIn profile', made], 'Read again'],
    ['no date', { madeAt: null }, ['Skills from your resume and LinkedIn profile', 'Your own changes stay.'], 'Read again'],
    ['only a resume', { sources: { resume: true, linkedin: false } }, ['Skills from your resume', made], 'Read again'],
    ['only LinkedIn', { sources: { resume: false, linkedin: true } }, ['Skills from your LinkedIn profile', made], 'Read again'],
    ['resume changed', { changed: ['resume', 'linkedin'] }, ['Skills from your resume and LinkedIn profile', 'Your resume changed since. These are the old skills.'], 'Read again'],
    ['LinkedIn changed', { changed: ['linkedin'] }, ['Skills from your resume and LinkedIn profile', 'Your LinkedIn profile changed since. These are the old skills.'], 'Read again'],
    ['reading', { state: 'running' }, ['Reading your resume and LinkedIn profile', 'About a minute. You can leave this page.'], null],
    ['asked for', { state: 'none' }, ['Reading your resume and LinkedIn profile', 'About a minute. You can leave this page.'], null],
    ['failed', { state: 'failed', error: 'boom' }, ['Skills from your resume and LinkedIn profile could not be read', 'Your own changes are safe. Try again.'], 'Try again'],
    ['unreadable edits', { error: 'Your saved skill edits cannot be read' }, ['Skills from your resume and LinkedIn profile', 'Your saved skill edits cannot be read'], 'Read again'],
  ] as const)('the box: %s', async (_case, change, lines, button) => {
    about = { ...about, ...(change as unknown as Partial<SkillsData['list']>) };
    await open();
    expect(words()).toEqual(lines);
    expect(within(box()).queryByRole('button')?.textContent ?? null).toBe(button);
    expect(!!box().querySelector('.animate-spin')).toBe(button === null);
  });

  it('Read again reads once, and focus stays on the box, never on a button', async () => {
    await open();
    const button = screen.getByRole('button', { name: 'Read again' });
    fireEvent.click(button);
    button.focus(); // a double click's second press lands on it again, before it has gone
    fireEvent.click(button);
    expect(document.activeElement).toBe(box());
    await waitFor(() => expect(words()[0]).toBe('Reading your resume and LinkedIn profile'));
    expect(reads).toBe(1);
  });

  it('asks again while the list is being read, and shows it when it is in', async () => {
    about = { ...about, state: 'running' };
    list = [];
    renderWithClient(<MySkills onResume={onResume} />);
    await screen.findByRole('heading', { name: 'Languages' });
    expect(screen.queryByRole('button', { name: /^See all/ })).toBeNull();
    list = LIST();
    about = { ...about, state: 'done' };
    expect(await screen.findByRole('button', { name: 'See all 6 skills' }, { timeout: 4000 })).toBeTruthy();
  });

  it.each([['on', null, 'done', true], ['off', null, 'done', false], ['on', 'stopped', 'done', false], ['off', null, 'running', true]] as const)('asks again for a read that is due or running: match %s, held %s, %s', async (m, h, state, asks) => {
    mode = m;
    about = { ...about, changed: ['resume'], held: h, state, canStop: state === 'running' };
    await open();
    if (state === 'running') expect(buttons()).toEqual(['Stop']); // switched off during the read: it can still be stopped
    if (asks) return waitFor(() => expect(gets).toBeGreaterThan(1), { timeout: 4000 });
    await act(() => new Promise((r) => setTimeout(r, 2500)));
    expect(gets).toBe(1);
  });

  const buttons = () => within(box()).queryAllByRole('button').map((b) => b.textContent);
  const pressBox = (name: string) => fireEvent.click(within(box()).getByRole('button', { name }));
  const frames = () => act(() => new Promise((r) => setTimeout(r, 100)));
  const reply = (path: 'stop' | 'undo', change: Partial<SkillsData['list']>) =>
    server.use(http.post(`*/api/skills/${path}`, () => { about = { ...about, ...change }; return HttpResponse.json(data()); }));

  it('Stop stops the read, says the skills are as before, and Read again has focus', async () => {
    about = { ...about, state: 'running', canStop: true };
    reply('stop', { state: 'done', canStop: false, held: 'stopped' });
    await open();
    expect(buttons()).toEqual(['Stop']);
    expect(box().querySelector('.animate-spin')).toBeTruthy();
    pressBox('Stop');
    await waitFor(() => expect(buttons()).toEqual(['Read again']));
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Read again'));
    expect(said()).toEqual(['Stopped. Your skills are as before.']);
  });

  it('offers Stop while a read waits on a pause, and none for one only due', async () => {
    paused = true;
    about = { ...about, state: 'none', canStop: true };
    await open();
    expect(buttons()).toEqual(['Stop']);
    cleanup();
    paused = false;
    about = { ...about, state: 'done', changed: ['resume'] };
    await open();
    expect(buttons()).toEqual(['Read again']);
  });

  it('a read that ends by itself hands Stop\'s focus to Read again', async () => {
    about = { ...about, state: 'running', canStop: true };
    await open();
    within(box()).getByRole('button', { name: 'Stop' }).focus();
    about = { ...about, state: 'done', canStop: false, change: { added: ['Rust'], gone: [], other: 0 } };
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Read again'), { timeout: 4000 });
  });

  it('after Read again, Stop has focus once the read is under way', async () => {
    server.use(http.post('*/api/skills/read', () => { about = { ...about, state: 'none', canStop: true }; return HttpResponse.json(data(), { status: 202 }); }));
    await open();
    pressBox('Read again');
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Stop'));
  });

  it('leaves focus where the person put it while a press was out', async () => {
    about = { ...about, state: 'running', canStop: true };
    reply('stop', { state: 'done', canStop: false });
    await open();
    pressBox('Stop');
    const elsewhere = screen.getByRole('button', { name: /^See all/ });
    elsewhere.focus();
    await waitFor(() => expect(buttons()).toEqual(['Read again']));
    await frames();
    expect(document.activeElement).toBe(elsewhere);
  });

  it('a refused press gives focus back to its button', async () => {
    server.use(http.post('*/api/skills/read', () => HttpResponse.json({ message: 'no' }, { status: 500 })));
    await open();
    pressBox('Read again');
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Read again'));
  });

  it('a press refused as already done asks for the skills again', async () => {
    about = { ...about, change: { added: ['Rust'], gone: [], other: 0 } };
    server.use(http.post('*/api/skills/undo', () => { about = { ...about, change: null }; return HttpResponse.json({ message: 'There is nothing to undo' }, { status: 409 }); }));
    await open();
    pressBox('Undo');
    await waitFor(() => expect(buttons()).toEqual(['Read again']));
  });

  it('a held Enter and the second click of a double one do nothing', async () => {
    await open();
    expect(fireEvent.keyDown(screen.getByRole('button', { name: 'Read again' }), { key: 'Enter', repeat: true })).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Read again' }), { detail: 2 });
    await frames();
    expect(reads).toBe(0);
  });

  const thirteen = Array.from({ length: 13 }, (_, i) => `N${i + 1}`);
  it.each([
    ['both kinds, long, and others', { added: thirteen, gone: thirteen.slice(0, 12), other: 3 },
      ['Read Dec 23: 13 new, 12 gone. Your own changes stay.', `+ New: ${thirteen.slice(0, 12).join(', ')}, and 1 more`, `− Gone: ${thirteen.slice(0, 12).join(', ')}`, '3 with another year or kind.']],
    ['only others', { added: [], gone: [], other: 1 }, ['Read Dec 23. Your own changes stay.', '1 with another year or kind.']],
  ])('says what the last read changed: %s', async (_case, change, lines) => {
    about = { ...about, change };
    await open();
    expect(words()).toEqual(['Skills from your resume and LinkedIn profile', ...lines]);
    expect(buttons()).toEqual(['Undo', 'Read again']);
  });

  it('keeps Undo and the changes back where a newer text is not read yet', async () => {
    about = { ...about, change: { added: ['Rust'], gone: [], other: 0 }, changed: ['resume'] };
    await open();
    expect(words()[1]).toBe('Your resume changed since. These are the old skills.');
    expect(buttons()).toEqual(['Read again']);
    cleanup();
    about = { ...about, changed: [], state: 'failed' };
    await open();
    expect(buttons()).toEqual(['Try again']);
  });

  it('Undo goes back a read and says which, over "changed since"', async () => {
    about = { ...about, change: { added: ['Rust'], gone: [], other: 0 } };
    reply('undo', { madeAt: '2026-12-01T12:00:00.000Z', change: null, held: 'undone', changed: ['resume'] });
    await open();
    pressBox('Undo');
    await waitFor(() => expect(words()).toEqual(['Skills from your resume and LinkedIn profile', 'Read Dec 1. You undid the newer read.']));
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Read again'));
    expect(said()).toEqual(['Your skills are as they were on Dec 1.']);
    cleanup();
    about = { ...about, change: { added: ['Rust'], gone: [], other: 0 }, held: null, changed: [] };
    reply('undo', { madeAt: null, change: null, held: 'undone' });
    await open();
    pressBox('Undo');
    await waitFor(() => expect(said().at(-1)).toBe('Your skills are as they were before.'));
  });

  it.each([
    [{}, ['Skills from your resume and LinkedIn profile', made]],
    [{ state: 'none' }, ['Skills from your resume and LinkedIn profile', made]],
    [{ state: 'failed' }, ['Skills from your resume and LinkedIn profile could not be read', 'Your own changes are safe.']],
  ] as const)('with the match off offers no read and shows none under way: %j', async (change, lines) => {
    mode = 'off';
    about = { ...about, ...change };
    await open();
    expect(words()).toEqual(lines);
    expect(within(box()).queryByRole('button')).toBeNull();
    expect(box().querySelector('.animate-spin')).toBeNull();
  });

  it('says the skills could not be loaded, and Try again brings them, staying put meanwhile', async () => {
    server.use(http.get('*/api/skills', () => HttpResponse.json({ message: 'no' }, { status: 500 })));
    renderWithClient(<MySkills onResume={onResume} />);
    expect((await screen.findByRole('alert')).textContent).toContain("Couldn't load your skills.");
    let release!: () => void;
    server.use(http.get('*/api/skills', async () => { await new Promise<void>((r) => (release = r)); return HttpResponse.json(data()); }));
    const retry = screen.getByRole('button', { name: 'Try again' });
    fireEvent.click(retry);
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(retry.isConnected).toBe(true);
    await act(async () => release());
    expect(await screen.findByRole('button', { name: /^See all/ })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  /** Undo on the newest message, and what it says in place of its own words. */
  const takeBack = () => (vi.mocked(toast).mock.calls.at(-1)![1] as { undo: { run: () => Promise<unknown> } }).undo.run();

  it('Undo sends nothing, and says so, where another window has changed the skill since', async () => {
    await open();
    choose('C#', 'now');
    await waitFor(() => expect(said()).toHaveLength(1));
    edits = { 'c#': { name: 'C#', listKind: 'language', counts: 'never' } };
    await act(async () => expect(await takeBack()).toBe('Changed since, so nothing was undone.'));
    expect(puts).toHaveLength(1);
    expect(edits['c#'].counts).toBe('never');
  });

  it('says None yet where the first list failed', async () => {
    about = { ...about, state: 'failed', error: 'boom' };
    list = [];
    renderWithClient(<MySkills onResume={onResume} />);
    expect(await screen.findByText('None yet.')).toBeTruthy();
  });

  it('without a resume or LinkedIn says where skills come from, with no Add button', async () => {
    about = { ...about, state: 'none', madeAt: null, sources: { resume: false, linkedin: false } };
    list = [];
    await open();
    expect(screen.getByText('Your skills come from your resume.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add new skill' })).toBeNull();
    expect(box()).toBeNull();
    press('Add your resume');
    expect(onResume).toHaveBeenCalledTimes(1);
  });

  it('All skills: counts, groups with languages open, a search that opens all, and Add for a name nobody has', async () => {
    edits = { git: { name: 'Git', listKind: 'tool', counts: 'never' } };
    await open();
    press(/^See all/);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'All skills' })));
    expect(screen.getByText('3 count, 2 count half, 1 off.')).toBeTruthy();
    const heads = () => screen.getAllByRole('heading', { level: 2 }).slice(1).map((h) => `${h.textContent} ${within(h).getByRole('button').getAttribute('aria-expanded')}`);
    expect(heads()).toEqual(['Languages2, 1 half true', 'Frameworks2 false', 'Databases1, 1 half false', 'Tools1, 1 off false']);
    expect(names(section('Languages'))).toEqual(['TypeScript', 'C#']);
    type('Find a skill', 'e');
    expect(heads()).toEqual(['Languages1 true', 'Frameworks2 true', 'Databases1, 1 half true']);
    expect(names(section('Frameworks'))).toEqual(['React', 'Express']);
    press(/^Frameworks/);
    expect(screen.queryByRole('combobox', { name: 'How React counts' })).toBeNull();
    type('Find a skill', 'ex');
    expect(counts('Express')).toBeTruthy();
    type('Find a skill', '');
    expect(heads()).toEqual(['Languages2, 1 half true', 'Frameworks2 false', 'Databases1, 1 half false', 'Tools1, 1 off false']);
    type('Find a skill', ' Terraform ');
    expect(screen.getByText('No skill called "Terraform".')).toBeTruthy();
    press('Add Terraform');
    expect(screen.getByLabelText<HTMLInputElement>('Skill').value).toBe('Terraform');
    type('Kind', 'cloud');
    press('Add');
    await waitFor(() => expect(names(section('Cloud'))).toEqual(['Terraform']));
    expect(screen.getByLabelText<HTMLInputElement>('Find a skill').value).toBe('');
    press('My skills');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'My skills' })));
    expect(screen.queryByLabelText('Find a skill')).toBeNull();
  });

  it('All skills: a new kind moves the row, in an opened group, and its pencil has focus', async () => {
    await open();
    press(/^See all/);
    press('Edit TypeScript');
    type('Kind', 'practice');
    press('Save');
    await waitFor(() => expect(names(section('Ways of working'))).toEqual(['TypeScript']));
    await waitFor(() => expect(document.activeElement).toBe(rowName('TypeScript')));
  });
});
