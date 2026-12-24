import { act, render, screen } from '@testing-library/react';
import { QueryClientProvider, useMutation } from '@tanstack/react-query';
import { http } from 'msw';
import { DECIDES, useDupAnswer, useMoveBack, useNotDuplicate, useOkRejected, usePatchJob, useSameCopy, useSetMoveNote, useSetStatus } from '@/api/hooks';
import { toast } from '@/lib/messages';
import { server } from '../../test/setup';
import { testQueryClient } from '../../test/fixtures';
import { Shortcuts } from './Shortcuts';

const key = (k: string, o: KeyboardEventInit = {}, on: Element = document.activeElement ?? document.body) => act(() => { on.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o })); });
const add = (html: string) => { const box = document.createElement('div'); box.innerHTML = html; document.body.appendChild(box); return box; };
const mount = (qc = testQueryClient(false), extra?: React.ReactNode) => render(<QueryClientProvider client={qc}><Shortcuts />{extra}</QueryClientProvider>);
const undone = vi.fn(async () => undefined);
beforeEach(() => { document.body.innerHTML = ''; localStorage.clear(); undone.mockClear(); act(() => toast.dismiss()); });
const decision = () => act(() => toast('Passed.', { undo: { said: '', failed: '', run: undone } }));

it('a held key does not repeat its action', () => {
  mount();
  decision();
  key('z', { repeat: true });
  expect(undone).not.toHaveBeenCalled();
  key('z');
  expect(undone).toHaveBeenCalledTimes(1);
});

it('Z waits while a decision is still out', async () => {
  const qc = testQueryClient(false);
  let release!: () => void;
  function Out() {
    const m = useMutation({ mutationKey: DECIDES, mutationFn: () => new Promise<void>((r) => { release = r; }) });
    return <button type="button" onClick={() => m.mutate()}>go</button>;
  }
  mount(qc, <Out />);
  decision();
  await act(async () => screen.getByRole('button', { name: 'go' }).click());
  key('z');
  expect(undone).not.toHaveBeenCalled();
  await act(async () => release());
  key('z');
  expect(undone).toHaveBeenCalledTimes(1);
});

const HOOKS: [string, () => { mutate: (v: never) => void }, unknown][] = [
  ['a move', () => useSetStatus(), { id: 1, status: 'applied' }],
  ['Keep out', () => useOkRejected(), { items: [] }],
  ['Move to Inbox', () => useMoveBack(1), { eventId: 1 }],
  ['an answer on a copy', () => useDupAnswer(1), { same: true, eventId: 1 }],
  ['Same job', () => useSameCopy(), 1],
  ['Different job', () => useNotDuplicate(), 1],
  ['an archive', () => usePatchJob(), { id: 1, archived: true }],
  ['a note on a move', () => useSetMoveNote(), { id: 1, eventId: 1, note: 'x' }],
];
it.each(HOOKS)('%s counts as a decision still out', async (_, useIt, vars) => {
  server.use(http.all('*/api/*', () => new Promise<never>(() => undefined)));
  const qc = testQueryClient(false);
  function Out() { const m = useIt(); return <button type="button" onClick={() => m.mutate(vars as never)}>go</button>; }
  mount(qc, <Out />);
  await act(async () => screen.getByRole('button', { name: 'go' }).click());
  expect(qc.isMutating({ mutationKey: DECIDES })).toBe(1);
});

it('/ and ? go by the character typed, also with Shift', () => {
  mount();
  add('<input data-search />');
  key('/', { shiftKey: true });
  expect(document.activeElement).toBe(document.querySelector('[data-search]'));
  (document.activeElement as HTMLElement).blur();
  key('?', { shiftKey: true });
  expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeTruthy();
});

it.each([
  ['nothing else happens', () => undefined, 1],
  ['a click elsewhere', () => document.body.click(), 0],
  ['another key', () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true })), 0],
  ['Back', () => window.dispatchEvent(new PopStateEvent('popstate')), 0],
])('A on a row whose job is slow to open: %s', async (_, then, pressed) => {
  vi.useFakeTimers();
  mount();
  const sent = vi.fn();
  add('<article data-job-id="5" tabindex="-1">Acme</article>').querySelector('article')!.focus();
  key('a');
  then();
  await act(() => vi.advanceTimersByTimeAsync(500));
  add('<div data-job-view="5"><button data-key="a">I applied</button></div>').querySelector('button')!.addEventListener('click', sent);
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(sent).toHaveBeenCalledTimes(pressed);
  vi.useRealTimers();
});
