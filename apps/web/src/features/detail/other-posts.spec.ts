import { type JobDetail, type OtherPost } from '@jh/shared';
import { act, renderHook } from '@testing-library/react';
import { openPostOf, removePost, removedOf, resetRemoved, restorePost, rowsOf, useRemoved } from './other-posts';

const post = (urlKey: string, url: string, site: string, employer = false): OtherPost => ({ urlKey, url, site, title: null, employer });
const ash = post('a', 'https://jobs.ashbyhq.com/valon/1', 'Ashby', true);
const fh = post('f', 'https://freehire.dev/j/1', 'freehire.dev');
const ADDED = 'https://www.linkedin.com/jobs/view/4495782498/';
type D = Pick<JobDetail, 'url' | 'otherPosts' | 'duplicateOf' | 'stopped'>;
const d: D = { duplicateOf: null, stopped: false, url: ADDED, otherPosts: { state: 'done', items: [ash, fh] } };
const keys = (items: OtherPost[], id = 1) => rowsOf(items, removedOf(id)).map((r) => [r.item.urlKey, r.removed]);

afterEach(resetRemoved);

it("I7: the employer's post, else the added one; switches on × and Undo with no refetch", () => {
  expect(openPostOf(d, removedOf(1))).toEqual({ href: ash.url, label: "Open post on Ashby (employer's site)" });
  removePost(1, ash, 0);
  expect(openPostOf(d, removedOf(1))).toEqual({ href: d.url, label: 'Open post on LinkedIn' });
  const refetched: D = { ...d, otherPosts: { state: 'done', items: [fh] } }; // the server now omits the removed row
  expect(keys([fh])).toEqual([['a', true], ['f', false]]);
  restorePost(1, 'a'); // Undo before any refetch: the kept item is live again in place
  expect(keys([fh])).toEqual([['a', false], ['f', false]]);
  expect(openPostOf(refetched, removedOf(1))?.href).toBe(ash.url);
});

it('an older API with no otherPosts, a hand job with no link', () => {
  expect(openPostOf({ duplicateOf: null, stopped: false, url: 'https://x.example/1' }, new Map())?.href).toBe('https://x.example/1');
  expect(openPostOf({ duplicateOf: null, stopped: false, url: '', otherPosts: { state: 'done', items: [] } }, new Map())).toBeNull();
});

it('several removed posts go back where they were, in whatever order they were removed; jobs are kept apart', () => {
  const [a, b, c, e] = ['a', 'b', 'c', 'e'].map((k) => post(k, `https://${k}.example/1`, k)) as [OtherPost, OtherPost, OtherPost, OtherPost];
  removePost(1, c, 2);
  removePost(1, a, 0);
  expect(keys([b, e])).toEqual([['a', true], ['b', false], ['c', true], ['e', false]]);
  expect(keys([a, b, c, e])).toEqual([['a', true], ['b', false], ['c', true], ['e', false]]); // before the refetch: no row twice
  restorePost(1, 'c');
  expect(keys([b, e])).toEqual([['a', true], ['b', false], ['c', false], ['e', false]]); // only c came back
  expect(keys([b, e], 2)).toEqual([['b', false], ['e', false]]);
  restorePost(1, 'nope');
  restorePost(2, 'a');
  expect(removedOf(1).size).toBe(2);
  expect(removedOf(2).size).toBe(0);
});

// Apart, so neither hook redraws on the other's subscription.
it('useRemoved redraws on × and Undo', () => {
  const { result } = renderHook(() => useRemoved(1));
  act(() => removePost(1, ash, 0));
  expect(result.current.get('a')?.removed).toBe(true);
  act(() => restorePost(1, 'a'));
  expect(result.current.get('a')?.removed).toBe(false);
});

it('a post taken off with × does not hide a folded link of the same address', () => {
  resetRemoved();
  const plain = { urlKey: 'a', url: 'https://a.example/1', site: 'A', title: null, employer: false };
  removePost(1, plain, 0);
  expect(rowsOf([{ ...plain, folded: { jobId: 9, at: '2026-12-20T12:00:00.000Z' } }], removedOf(1)).map((r) => r.removed)).toEqual([false]);
});
