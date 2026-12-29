import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClientProvider, useMutation } from '@tanstack/react-query';
import { http } from 'msw';
import { DECIDES, useDupAnswer, useMoveBack, useNotDuplicate, useOkRejected, usePatchJob, useSameCopy, useSetMoveNote, useSetStatus } from '@/api/hooks';
import { saveTaken, toast } from '@/lib/messages';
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

const chat = () => {
  const c = add('<section data-chat="1"><textarea>ab</textarea><button data-leave-chat>X</button></section>');
  decision();
  return { box: c.querySelector('textarea')!, x: c.querySelector('button')!, gone: () => c.remove() };
};

it('with a chat on screen a letter goes to the end of its question and is no shortcut', () => {
  mount();
  const c = chat();
  c.box.setSelectionRange(0, 0);
  key('z', {}, document.body);
  expect([document.activeElement, c.box.selectionStart, undone.mock.calls.length]).toEqual([c.box, 2, 0]);
});

it.each([['body', () => document.body], ['the box', (b: HTMLElement) => b]])('a chat gone while typing (from %s) swallows letters until 1.5 s of silence after the last one typed', (_, from) => {
  vi.useFakeTimers();
  mount();
  const c = chat();
  key('x', {}, from(c.box));
  c.gone();
  vi.advanceTimersByTime(1499);
  expect(fireEvent.keyDown(document.body, { key: 'z' })).toBe(false);
  expect(undone).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1499); // a swallowed letter starts the wait again
  expect(fireEvent.keyDown(document.body, { key: 'z' })).toBe(false);
  expect(undone).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1500);
  key('z', {}, document.body);
  expect(undone).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
});

it.each([['the X', (x: HTMLElement) => x.click()], ['Escape', (x: HTMLElement) => key('Escape', {}, x)]])('%s ends that at once', (_, leave) => {
  mount();
  const c = chat();
  key('x', {}, document.body);
  leave(c.x);
  c.gone();
  key('z', {}, document.body);
  expect(undone).toHaveBeenCalledTimes(1);
});

it('a menu on its way out no longer keeps the letter from the question; an open one does', () => {
  mount();
  const c = chat();
  const menu = add('<div role="menu" data-state="open"></div>').firstElementChild as HTMLElement;
  key('z', {}, document.body);
  expect(document.activeElement).not.toBe(c.box);
  menu.dataset.state = 'closed';
  key('z', {}, document.body);
  expect([document.activeElement, undone.mock.calls.length]).toEqual([c.box, 0]);
});

it.each([['a press', 0, 1], ["the mouse's Back button", 3, 0]])('%s after the chat went: the shortcuts are back or not', (_, button, calls) => {
  mount();
  const c = chat();
  key('x', {}, document.body);
  c.gone();
  act(() => { document.body.dispatchEvent(new MouseEvent('pointerup', { button, bubbles: true })); });
  key('z', {}, document.body);
  expect(undone).toHaveBeenCalledTimes(calls);
});

it.each(['<input />', '<textarea></textarea>', '<div contenteditable="true"></div>'])('after typing in %s, gone with Enter, letters do nothing until a pause', (html) => {
  vi.useFakeTimers();
  mount();
  decision();
  const holder = add(html);
  key('x', {}, holder.firstElementChild!);
  holder.remove();
  expect(fireEvent.keyDown(document.body, { key: 'z' })).toBe(false);
  vi.advanceTimersByTime(1500);
  expect(undone).not.toHaveBeenCalled();
  key('z', {}, document.body);
  expect(undone).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
});

it.each(['<input type="checkbox" />', '<select></select>'])('a letter on %s is no typing', (html) => {
  mount();
  decision();
  key('x', {}, add(html).firstElementChild!);
  key('z', {}, document.body);
  expect(undone).toHaveBeenCalledTimes(1);
});

it('Tab after typing: the shortcuts are back', () => {
  mount();
  decision();
  const box = add('<input />').firstElementChild!;
  key('x', {}, box);
  key('Tab', {}, box);
  key('z', {}, document.body);
  expect(undone).toHaveBeenCalledTimes(1);
});

it('Escape closes the chat from anywhere, after whatever has its own Escape', () => {
  mount();
  const closed = vi.fn();
  add('<section data-chat="1"><button data-leave-chat>X</button></section>').querySelector('button')!.addEventListener('click', closed);
  const own = add('<input /><div data-own-escape><button>q</button></div>');
  key('Escape', {}, own.querySelector('input')!);
  key('Escape', {}, own.querySelector('button')!);
  const menu = add('<div role="menu"></div>');
  key('Escape', {}, document.body);
  menu.remove();
  expect(closed).not.toHaveBeenCalled();
  key('Escape', {}, document.body);
  expect(closed).toHaveBeenCalledTimes(1);
});

it.each(['Enter', 'Backspace', 'ArrowLeft'])('%s in a text box starts the wait, also when the box takes the key for itself', (k) => {
  mount();
  decision();
  const box = add('<textarea></textarea>').firstElementChild!;
  box.addEventListener('keydown', (e) => e.preventDefault());
  key(k, {}, box);
  key('z', {}, document.body);
  expect(undone).not.toHaveBeenCalled();
});

it('a paste in a text box starts the wait', () => {
  mount();
  decision();
  fireEvent.input(add('<input />').firstElementChild!);
  key('z', {}, document.body);
  expect(undone).not.toHaveBeenCalled();
});

it.each([['goes by itself', true, 0, true], ['goes by itself before a key is typed', true, 0, false], ['is left by Escape', false, 1, true]])('a text box that %s: the wait runs from when it went', (_, stays, calls, typing) => {
  vi.useFakeTimers();
  mount();
  decision();
  const box = add('<input />').querySelector('input')!;
  box.focus();
  if (typing) key('x', {}, box);
  vi.advanceTimersByTime(3000);
  if (!stays) key('Escape', {}, box);
  act(() => { box.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); box.remove(); vi.advanceTimersByTime(1); });
  key('z', {}, document.body);
  expect(undone).toHaveBeenCalledTimes(calls);
  vi.useRealTimers();
});

it('a press into the box is no turning away from it: the wait runs from when the box went by itself', () => {
  vi.useFakeTimers();
  mount();
  decision();
  const box = add('<input />').querySelector('input')!;
  box.focus();
  act(() => { box.dispatchEvent(new MouseEvent('pointerup', { button: 0, bubbles: true })); });
  vi.advanceTimersByTime(3000);
  act(() => { box.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); box.remove(); vi.advanceTimersByTime(1); });
  key('z', {}, document.body);
  expect(undone).not.toHaveBeenCalled();
  vi.useRealTimers();
});

it('a letter typed in a box that stops the keydown is still heard: the wait runs from it', () => {
  mount();
  decision();
  const box = add('<textarea></textarea>').querySelector('textarea')!;
  box.addEventListener('keydown', (e) => e.stopPropagation());
  key('x', {}, box);
  key('z', {}, document.body);
  expect(undone).not.toHaveBeenCalled();
});

it('a picked-up card keeps the keys: no undo, no search', () => {
  mount();
  decision();
  const card = add('<input data-search /><article data-held tabindex="-1">Acme</article>').querySelector('article')!;
  card.focus();
  key('z');
  key('/');
  expect(undone).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(card);
  card.removeAttribute('data-held');
  key('z');
  expect(undone).toHaveBeenCalledTimes(1);
});

it('Escape with a card picked up leaves the chat open', () => {
  mount();
  const page = add('<div data-chat><button data-leave-chat>Close</button></div><article data-held>Acme</article>');
  const closed = vi.fn();
  page.querySelector('button')!.addEventListener('click', closed);
  key('Escape');
  expect(closed).not.toHaveBeenCalled();
  page.querySelector('article')!.removeAttribute('data-held');
  key('Escape');
  expect(closed).toHaveBeenCalledTimes(1);
});

it.each([
  ['with a chat on screen', '<div data-chat><textarea></textarea></div>', false],
  ['right after typing', '<input />', true],
])("a select's button %s does not hear the letters", (_, html, typedFirst) => {
  mount();
  const page = add(`${html}<button role="combobox">Failed</button>`);
  const heard = vi.fn();
  const select = page.querySelector('button')!;
  select.addEventListener('keydown', (e) => heard(e.key));
  if (typedFirst) key('x', {}, page.querySelector('input')!);
  select.focus();
  key('p');
  expect(heard).not.toHaveBeenCalled();
  // Space is the control's own key still.
  if (!typedFirst) { key(' ', {}, select); expect(heard).toHaveBeenCalledWith(' '); }
});

it("a select's button with no chat and nothing typed hears its letters", () => {
  mount();
  const select = add('<button role="combobox">Failed</button>').querySelector('button')!;
  const heard = vi.fn();
  select.addEventListener('keydown', heard);
  select.focus();
  key('p');
  expect(heard).toHaveBeenCalledTimes(1);
});

it('R puts the cursor in the message\'s box, and is nothing without one', () => {
  mount();
  key('r');
  expect(document.activeElement).toBe(document.body);
  add('<input data-message-box aria-label="Reason" />');
  const press = new KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true });
  act(() => { document.body.dispatchEvent(press); });
  expect([document.activeElement?.getAttribute('aria-label'), press.defaultPrevented]).toEqual(['Reason', true]);
});

it('a Save that is taken counts as typing, however it was pressed, until a pause or a click elsewhere', async () => {
  vi.useFakeTimers();
  mount();
  decision();
  add('<div data-message-bar data-refusing><button id="x">x</button></div><p>page</p>');
  const up = (sel: string) => act(() => { document.querySelector(sel)!.dispatchEvent(new MouseEvent('pointerup', { bubbles: true })); });
  key('Tab'); // the way to the button
  act(() => saveTaken());
  key('z');
  up('#x'); // a press the bar refuses is nothing at all
  key('z');
  expect(undone).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
  key('z');
  expect(undone).toHaveBeenCalledTimes(1);
  await act(() => Promise.resolve());
  decision();
  act(() => saveTaken());
  up('p');
  key('z');
  expect(undone).toHaveBeenCalledTimes(2);
  vi.useRealTimers();
});
