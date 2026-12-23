import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from '@/lib/messages';
import { copy, type JobDetail } from '@jh/shared';
import { server } from '../../test/setup';
import { detail, renderWithClient, openTab } from '../../test/fixtures';
import { jobInSentence } from '../../lib/format';
import { DetailSheet } from './DetailSheet';

vi.mock('@/lib/messages', async (orig) => ({ ...await orig<typeof import('@/lib/messages')>(), toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

// The detail's saves whose error shows only in the panel: failing once their card is gone (the panel closed), a toast says so, once;
// failing while it shows, the panel says so and no toast does.
const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const hold = () => { let open!: () => void; const gate = new Promise<void>((r) => { open = r; }); return { gate, open }; };
const withRound = () => detail(1, { rounds: [{ id: 7, n: 1, kind: 'Technical', scheduledAt: null, people: [], notes: '', outcome: 'Pending' }] });
const failedRead = () => detail(1, { status: 'initialized', score: null, parse: null, companyResearch: null, scoreDetail: null, error: { run: 'read', kind: 'removed', message: 'Removed.' } });
const fail = (gate?: Promise<void>) => async () => { await gate; return HttpResponse.json({ message: 'boom' }, { status: 500 }); };

const open = async (d: JobDetail) => {
  server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(d)), http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])));
  const r = renderWithClient(<DetailSheet id={d.id} onClose={() => undefined} />);
  await screen.findByRole('button', { name: 'Close' });
  if (screen.queryByRole('tab', { name: /^Progress/ })) await openTab(/^Progress/);
  return r;
};

type Site = { name: string; d: () => JobDetail; route: (gate?: Promise<void>) => ReturnType<typeof http.post>; act: () => void; lost: (d: JobDetail) => string; inline: RegExp };
const SITES: Site[] = [
  {
    name: 'Add a round', d: withRound, route: (g) => http.post('*/api/jobs/:id/rounds', fail(g)), lost: (d) => copy.lost.roundAdd(jobInSentence(d)), inline: /boom/,
    act: () => { fireEvent.click(screen.getByRole('button', { name: 'Add a round' })); fireEvent.change(screen.getByLabelText('What kind of round'), { target: { value: 'Tech' } }); fireEvent.click(screen.getByRole('button', { name: 'Save round' })); },
  },
  {
    name: 'an edited round', d: withRound, route: (g) => http.patch('*/api/rounds/:id', fail(g)), lost: (d) => copy.lost.roundSave(1, jobInSentence(d)), inline: /boom/,
    act: () => { fireEvent.click(screen.getByRole('button', { name: 'Edit round 1' })); fireEvent.click(screen.getByRole('button', { name: 'Save round' })); },
  },
  {
    name: 'a deleted round', d: withRound, route: (g) => http.delete('*/api/rounds/:id', fail(g)), lost: (d) => copy.lost.roundDelete(1, jobInSentence(d)), inline: /boom/,
    act: () => { fireEvent.click(screen.getByRole('button', { name: 'Delete round 1' })); fireEvent.click(screen.getByRole('button', { name: 'Delete' })); },
  },
  {
    name: 'Read it', d: failedRead, route: (g) => http.post('*/api/jobs/:id/source', fail(g)), lost: (d) => copy.lost.source(jobInSentence(d)), inline: /boom/,
    act: () => { fireEvent.change(screen.getByLabelText('Paste the job post text'), { target: { value: 'Senior dev at X' } }); fireEvent.click(screen.getByRole('button', { name: 'Read it' })); },
  },
];

beforeEach(() => { vi.mocked(toast.error).mockClear(); });

describe.each(SITES)('$name', (site) => {
  it('failing after the panel closed: one toast', async () => {
    const h = hold();
    const d = site.d();
    const { unmount } = await open(d);
    server.use(site.route(h.gate));
    site.act();
    await settle();
    unmount();
    h.open();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(site.lost(d), expect.objectContaining({ id: expect.any(String) })));
    await settle();
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
  it('failing while the panel shows: inline only', async () => {
    await open(site.d());
    server.use(site.route());
    site.act();
    expect(await screen.findByText(site.inline)).toBeTruthy();
    await settle();
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe('Add a round', () => {
  it('failing after its form was cancelled: one toast, the form holding the error is gone', async () => {
    const h = hold();
    const d = withRound();
    await open(d);
    server.use(http.post('*/api/jobs/:id/rounds', fail(h.gate)));
    SITES[0].act();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    h.open();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(copy.lost.roundAdd(jobInSentence(d)), expect.anything()));
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
});

describe('a round outcome', () => {
  it('an older change failing after the panel closed, with a newer one saved: no toast', async () => {
    const h = hold();
    let n = 0;
    const { unmount } = await open(withRound());
    server.use(http.patch('*/api/rounds/:id', async () => (++n === 1 ? fail(h.gate)() : HttpResponse.json({}))));
    const pick = async (o: string) => {
      fireEvent.click(screen.getByRole('combobox', { name: 'Outcome of round 1' }));
      fireEvent.click(await screen.findByRole('option', { name: o }));
    };
    await pick('Passed');
    await pick('Failed');
    await waitFor(() => expect(n).toBe(2));
    unmount();
    h.open();
    await settle(50);
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe('a round edit and its outcome', () => {
  it('an edit failing after its form was cancelled, with a later outcome change saved: one toast for the edit', async () => {
    const h = hold();
    const d = withRound();
    let n = 0;
    const { unmount } = await open(d);
    server.use(http.patch('*/api/rounds/:id', async () => (++n === 1 ? fail(h.gate)() : HttpResponse.json({}))));
    fireEvent.click(screen.getByRole('button', { name: 'Edit round 1' }));
    fireEvent.change(screen.getByLabelText('What kind of round'), { target: { value: 'Onsite' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Outcome of round 1' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Passed' }));
    await waitFor(() => expect(n).toBe(2));
    unmount();
    h.open();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(copy.lost.roundSave(1, jobInSentence(d)), { id: expect.stringMatching(/^round-7-edit-\d+$/) }));
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
  it("a failed outcome change keeps its error on the card while an edit saves; the edit form shows only the edit's", async () => {
    await open(withRound());
    let n = 0;
    server.use(http.patch('*/api/rounds/:id', async () => (++n === 1 ? HttpResponse.json({ message: 'outcome boom' }, { status: 500 }) : HttpResponse.json({}))));
    fireEvent.click(screen.getByRole('combobox', { name: 'Outcome of round 1' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Passed' }));
    expect(await screen.findByText('outcome boom')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit round 1' }));
    expect(screen.queryByText('outcome boom')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save round' })).toBeNull());
    expect(screen.getByText('outcome boom')).toBeTruthy();
  });
});

// A save made from a form that was closed and opened again settles for the opening it was made from.
describe.each([
  ['Add a round', () => fireEvent.click(screen.getByRole('button', { name: 'Add a round' }))],
  ['Edit', () => fireEvent.click(screen.getByRole('button', { name: 'Edit round 1' }))],
] as const)('%s form opened again while its first save is out', (name, openForm) => {
  const route = (gate: Promise<void>, status: number) => name === 'Add a round'
    ? http.post('*/api/jobs/:id/rounds', async () => { await gate; return status < 400 ? HttpResponse.json({}) : HttpResponse.json({ message: 'late boom' }, { status }); })
    : http.patch('*/api/rounds/:id', async () => { await gate; return status < 400 ? HttpResponse.json({}) : HttpResponse.json({ message: 'late boom' }, { status }); });
  const firstSaveThenReopen = async (status: number) => {
    const h = hold();
    await open(withRound());
    server.use(route(h.gate, status));
    openForm();
    fireEvent.change(screen.getByLabelText('What kind of round'), { target: { value: 'First' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save round' }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    openForm();
    fireEvent.change(screen.getByLabelText('What kind of round'), { target: { value: 'Typed again' } });
    h.open();
    await settle(60);
  };
  it('its late success leaves the reopened form and its text alone', async () => {
    await firstSaveThenReopen(200);
    expect((screen.getByLabelText('What kind of round') as HTMLInputElement).value).toBe('Typed again');
  });
  it('its late failure toasts and does not show in the reopened form', async () => {
    await firstSaveThenReopen(500);
    expect(screen.queryByText('late boom')).toBeNull();
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
});

// The first save held then failing, every later one saved.
const firstFails = (method: 'post' | 'patch', gate: Promise<void>) => {
  let n = 0;
  return http[method](method === 'post' ? '*/api/jobs/:id/rounds' : '*/api/rounds/:id', async () => (++n === 1 ? fail(gate)() : HttpResponse.json({})));
};
// A form opened again while a save is out reads "Saving...".
const saveAs = (kind: string) => { fireEvent.change(screen.getByLabelText('What kind of round'), { target: { value: kind } }); fireEvent.click(screen.getByRole('button', { name: /^(Save round|Saving\.\.\.)$/ })); };
describe.each([
  ['Add a round', 'post', () => fireEvent.click(screen.getByRole('button', { name: 'Add a round' }))],
  ['Edit', 'patch', () => fireEvent.click(screen.getByRole('button', { name: 'Edit round 1' }))],
] as const)('%s: a save that fails after a later one saved', (_name, method, openForm) => {
  it('from a form closed and opened again, still toasts', async () => {
    const h = hold();
    await open(withRound());
    server.use(firstFails(method, h.gate));
    openForm();
    saveAs('First');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    openForm();
    saveAs('Second');
    await settle(60);
    h.open();
    await settle(60);
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
  it('from a panel closed and opened again, still toasts', async () => {
    const h = hold();
    const first = await open(withRound());
    server.use(firstFails(method, h.gate));
    openForm();
    saveAs('First');
    await settle();
    first.unmount();
    await open(withRound());
    openForm();
    saveAs('Second');
    await settle(60);
    h.open();
    await settle(60);
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
});

// A form's number after a Cancel must not be one the next panel hands out. The Cancels are counted so that, numbered per form,
// the reopened panel's form would get the very number of the first save: the add form is the panel's only one, the edit form has the
// add form numbered after it.
describe.each([
  ['an add', 'post', 'Add a round', () => detail(1, { rounds: [] }), 1],
  ['an edit', 'patch', 'Edit round 1', withRound, 2],
] as const)('%s from a form cancelled first', (_name, method, button, d, cancels) => {
  it('fails after the panel was opened again and a save there saved: still toasts', async () => {
    const h = hold();
    const first = await open(d());
    server.use(firstFails(method, h.gate));
    for (let i = 0; i < cancels; i++) {
      fireEvent.click(screen.getByRole('button', { name: button }));
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    }
    fireEvent.click(screen.getByRole('button', { name: button }));
    saveAs('First');
    await settle();
    first.unmount();
    await open(d());
    fireEvent.click(screen.getByRole('button', { name: button }));
    saveAs('Second');
    await settle(60);
    h.open();
    await settle(60);
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
});

describe('alive gates', () => {
  it('a delete that lands after the panel closed moves no focus', async () => {
    const h = hold();
    const { unmount } = await open(withRound());
    server.use(http.delete('*/api/rounds/:id', async () => { await h.gate; return new HttpResponse(null, { status: 204 }); }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete round 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await settle();
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    unmount();
    outside.focus();
    h.open();
    await settle(60);
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });
  it('Read it failures toast under the job\'s own id', async () => {
    const h = hold();
    const d = failedRead();
    const { unmount } = await open(d);
    server.use(http.post('*/api/jobs/:id/source', fail(h.gate)));
    SITES[3].act();
    await settle();
    unmount();
    h.open();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(copy.lost.source(jobInSentence(d)), { id: 'source-1' }));
  });
});
