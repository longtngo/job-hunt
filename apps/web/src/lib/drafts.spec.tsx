import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { testQueryClient } from '../test/fixtures';
import { useDraft, useDrafts, useSave } from './drafts';

/** A form at one key: its draft, its save, and the map both write to. */
function form() {
  const qc = testQueryClient();
  const close = vi.fn();
  const view = renderHook(() => ({ d: useDraft('k', { a: '', b: '' }), flow: useSave('k', close), map: useDrafts<object>() }), {
    wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
  });
  let land: () => void = () => undefined;
  const done = vi.fn(() => view.result.current.flow.drop());
  // Out, and seen to be out: the close watches for the end of that.
  const save = async () => {
    await act(async () => view.result.current.flow.save(() => new Promise<void>((r) => { land = r; }), done));
    await waitFor(() => expect(view.result.current.flow.busy).toBe(true));
  };
  const type = (k: 'a' | 'b', v: string) => act(async () => view.result.current.d.set(k, v));
  const answer = () => act(async () => { land(); await new Promise((r) => setTimeout(r, 20)); });
  return { view, close, done, save, type, answer };
}

describe('useSave: a landing save removes only what it saved', () => {
  it('nothing typed since: the draft goes and the form closes', async () => {
    const f = form();
    await f.type('a', 'one');
    await f.save();
    await f.answer();
    expect(f.view.result.current.map.get('k')).toBeUndefined();
    expect(f.done).toHaveBeenCalled();
    expect(f.close).toHaveBeenCalled();
  });

  it('text typed while it was out stays, and the form stays open', async () => {
    const f = form();
    await f.type('a', 'one');
    await f.save();
    await f.type('b', 'two');
    await f.answer();
    expect(f.view.result.current.map.get('k')).toEqual({ b: 'two' });
    expect(f.done).not.toHaveBeenCalled();
    expect(f.close).not.toHaveBeenCalled();
  });

  it('a form dropped and typed in again keeps its text', async () => {
    const f = form();
    await f.type('a', 'one');
    await f.save();
    await act(async () => f.view.result.current.flow.drop());
    await f.type('a', 'again');
    // the dropped form's own done does not remove the draft that followed it
    f.done.mockImplementation(() => undefined);
    await f.answer();
    expect(f.view.result.current.map.get('k')).toEqual({ a: 'again' });
  });
});
