import { act, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { ApiError } from '@/api/client';
import { MessageBar } from '@/features/shell/MessageBar';
import { dismissMessage, runUndo, toast, type Undo } from './messages';

const shown = () => document.querySelector('[data-message-bar] .flex-1')?.textContent ?? null;
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const say = (f: () => void) => act(f);
const undo = (name: string, run: () => Promise<unknown> = () => Promise.resolve()): Undo => ({ said: `${name} is back.`, failed: `Couldn't undo ${name}.`, run });

beforeEach(() => { vi.useFakeTimers(); document.body.innerHTML = ''; render(createElement(MessageBar)); });
afterEach(() => { act(() => toast.dismiss()); vi.useRealTimers(); });

it('one message at a time, gone after 10 seconds', async () => {
  say(() => toast('One'));
  say(() => toast('Two'));
  expect(shown()).toBe('Two');
  await tick(9_900);
  expect(shown()).toBe('Two');
  await tick(200);
  expect(shown()).toBeNull();
});

it('a failure is never replaced unseen: the success waits for it to go, and only the newest success is kept', async () => {
  say(() => toast.error('Refused'));
  say(() => toast('Saved one'));
  say(() => toast('Saved two'));
  say(() => toast.error('Refused too'));
  expect(shown()).toBe('Refused');
  say(dismissMessage);
  expect(shown()).toBe('Saved two');
  say(() => toast('Saved three'));
  // The second failure still has its turn, and replaces nothing that failed.
  expect(shown()).toBe('Saved three');
  await tick(10_100);
  expect(shown()).toBe('Refused too');
});

it.each([
  ['a menu is open', () => { document.body.appendChild(Object.assign(document.createElement('div'), { role: 'menu' })); return () => document.querySelector('[role="menu"]')!.remove(); }],
  ['text is being typed', () => { const box = document.body.appendChild(document.createElement('input')); box.focus(); return () => box.blur(); }],
])('while %s, a message neither ends nor is replaced by background work', async (_, busy) => {
  say(() => toast('Passed'));
  const free = busy();
  say(() => toast('Acme is back.', { waits: true }));
  expect(shown()).toBe('Passed');
  await tick(60_000);
  expect(shown()).toBe('Passed');
  free();
  await tick(1000);
  expect(shown()).toBe('Acme is back.');
});

it('holds up to 20 decisions and takes back the newest first', async () => {
  const done: number[] = [];
  say(() => { for (let i = 1; i <= 21; i++) toast(`Did ${i}`, { undo: undo(String(i), async () => void done.push(i)) }); });
  for (let i = 0; i < 22; i++) { await act(async () => { runUndo(); }); }
  expect(done).toEqual(Array.from({ length: 20 }, (_, i) => 21 - i));
});

it('a refused Undo says so and is dropped, the older one stays; a server that did not answer keeps it', async () => {
  const older = vi.fn(async () => undefined);
  const gone = vi.fn(() => Promise.reject(new ApiError(400, 'Nothing to undo.')));
  const down = vi.fn().mockRejectedValueOnce(new ApiError(503, 'No server.')).mockResolvedValue(undefined);
  say(() => { toast('a', { undo: undo('a', older) }); toast('b', { undo: undo('b', gone) }); toast('c', { undo: undo('c', down) }); });
  await act(async () => { runUndo(); });
  expect(shown()).toBe("Couldn't undo c. No server.");
  await act(async () => { runUndo(); });
  expect([down.mock.calls.length, shown()]).toEqual([2, 'c is back.']);
  await act(async () => { runUndo(); });
  expect(shown()).toBe("Couldn't undo b. It has changed since.");
  await act(async () => { runUndo(); });
  expect([gone.mock.calls.length, older.mock.calls.length]).toEqual([1, 1]);
});

it('its Undo button offers the next older one once it has answered', async () => {
  say(() => { toast('a', { undo: undo('a') }); toast('b', { undo: undo('b') }); });
  await act(async () => { screen.getByRole('button', { name: /^Undo/ }).click(); });
  expect(shown()).toBe('b is back.');
  await act(async () => { screen.getByRole('button', { name: /^Undo/ }).click(); });
  expect([shown(), screen.queryByRole('button', { name: /^Undo/ })]).toEqual(['a is back.', null]);
});

it('a floating run box beside the app holds no message back; an open box does', async () => {
  const box = document.body.appendChild(Object.assign(document.createElement('div'), { role: 'dialog' }));
  say(() => toast('Background', { waits: true }));
  expect(shown()).toBe('Background');
  say(dismissMessage);
  box.dataset.state = 'open';
  say(() => toast('Later', { waits: true }));
  expect(shown()).toBeNull();
  box.remove();
  await tick(1000);
  expect(shown()).toBe('Later');
});

it('an Undo leaves an unrelated failure on screen', async () => {
  say(() => toast('a', { undo: undo('a') }));
  say(() => toast.error('Something else failed'));
  await act(async () => { runUndo(); });
  expect(shown()).toBe('Something else failed');
  say(dismissMessage);
  expect(shown()).toBe('a is back.');
});
