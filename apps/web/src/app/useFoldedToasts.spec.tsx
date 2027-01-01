import { act, render, screen } from '@testing-library/react';
import type { FoldedLink, JobRef, JobsData } from '@jh/shared';
import { MessageBar } from '@/features/shell/MessageBar';
import { dismissMessage, toast } from '@/lib/messages';
import { useFoldedToasts } from './useFoldedToasts';

const opened = vi.fn(), seen = vi.fn();
const into: JobRef = { id: 7, company: 'Acme', companySource: 'post', via: [], url: 'https://a.test/7', status: 'done', archived: false, title: 'Cook',
  history: [{ kind: 'done', outcome: 'Abandoned', ended: 'passed', at: '2026-12-04T12:00:00.000Z' }] };
const T = (m: number) => `2026-12-20T10:${String(m).padStart(2, '0')}:00.000Z`;
const link = (jobId: number, m: number, o: Partial<FoldedLink> = {}): FoldedLink => ({ jobId, eventId: jobId * 10, at: T(m), by: 'app', waiting: true, mine: true, title: 'Cook', company: 'Copy', url: `https://a.test/${jobId}`, into, ...o });
const list = (m: number, ...folded: FoldedLink[]): JobsData => ({ jobs: [], noProfile: false, rejected: [], line: 5, now: T(m), folded });
function Probe({ data }: { data: JobsData }) { useFoldedToasts(data, opened, seen); return null; }
const view = (data: JobsData) => {
  const r = render(<><Probe data={data} /><MessageBar /></>);
  return (next: JobsData) => r.rerender(<><Probe data={next} /><MessageBar /></>);
};
const said = () => screen.queryAllByText(/[Ll]inks? added/).map((e) => e.textContent);
const ONE = 'Link added to Cook, Acme (you passed Dec 4).';

beforeEach(() => { toast.dismiss(); vi.clearAllMocks(); });

it('says nothing on load, then one new link of your own with Open on the job it went to', () => {
  const next = view(list(5, link(1, 4)));
  expect(said()).toEqual([]);
  // Beside the new one: one a search found, and one folded before the last list.
  next(list(10, link(2, 8), link(3, 8, { mine: false }), link(1, 4)));
  expect(said()).toEqual([ONE]);
  act(() => screen.getByRole('button', { name: 'Open' }).click());
  expect(opened).toHaveBeenCalledWith(7);
});

it('counts a second poll\'s link with the one still showing, and starts again once the message has gone', () => {
  const next = view(list(5));
  next(list(10, link(2, 8)));
  next(list(15, link(3, 12), link(2, 8)));
  expect(said()).toEqual(['2 links added to jobs you have.']);
  act(() => screen.getByRole('button', { name: 'See them' }).click());
  expect(seen).toHaveBeenCalledTimes(1);
  expect(said()).toEqual([]);
  next(list(20, link(4, 18), link(3, 12), link(2, 8)));
  expect(said()).toEqual([ONE]);
});

it('a link unfolded or cleared while the message waits its turn is not in it; with none left nothing is said', () => {
  const next = view(list(5));
  toast('Saved.', { undo: { said: '', failed: '', run: async () => undefined } }); // news waits behind an Undo
  next(list(10, link(2, 8), link(3, 8), link(4, 8)));
  next(list(15, link(2, 8), link(3, 8, { waiting: false }))); // 3 cleared, 4 unfolded
  act(() => dismissMessage());
  expect(said()).toEqual([ONE]);
  next(list(20));
  expect(said()).toEqual([]);
});

it('says the link again when the job it went to changes while the message shows', () => {
  const next = view(list(5));
  next(list(10, link(2, 8), link(3, 8, { mine: false })));
  next(list(15, link(2, 8, { into: { ...into, id: 9, title: 'Baker' } }), link(3, 8, { mine: false })));
  expect(said()).toEqual(['Link added to Baker, Acme (you passed Dec 4).']);
  act(() => screen.getByRole('button', { name: 'Open' }).click());
  expect(opened).toHaveBeenCalledWith(9);
});

it('a list with no clock, from an older API, keeps the place of the one before', () => {
  const next = view(list(5));
  next({ jobs: [], noProfile: false, rejected: [], line: 5 });
  next(list(10, link(2, 8), link(3, 8, { mine: false })));
  expect(said()).toEqual([ONE]);
});
