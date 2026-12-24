import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AppErrorBoundary } from './CrashScreen';
import { Box, EmptyScreen, ErrorScreen } from './StateScreens';

const KEY = 'jh-crash-reloaded';
const Bomb = ({ what }: { what: unknown }): never => { throw what; };
const mount = (...thrown: unknown[]) => render(<AppErrorBoundary><Bomb what={thrown.length ? thrown[0] : new TypeError('boom')} /></AppErrorBoundary>); // mount(undefined) throws undefined
const replace = vi.fn();
const reload = vi.fn();
const at = (url: string) => { window.history.replaceState(null, '', url); vi.stubGlobal('location', { ...window.location, reload, replace }); };

beforeEach(() => {
  sessionStorage.clear();
  reload.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught render error
  replace.mockReset();
  at('/');
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('AppErrorBoundary', () => {
  it('I1: a render throw shows the generic screen with Reload and collapsed Details holding the message', () => {
    mount();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeTruthy();
    expect(screen.getByText('Nothing was lost; your data stays on this computer. Reloading usually fixes it - especially after an update.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBe(document.activeElement);
    expect(screen.getByRole('button', { name: 'Reload' }).dataset.variant).toBe('default');
    expect(screen.queryByRole('button', { name: 'Copy error' })).toBeNull();
    const d = document.querySelector('details') as HTMLDetailsElement;
    expect(d.open).toBe(false);
    expect(d.textContent).toContain('boom');
  });

  it.each([[undefined], ['plain string']])('F3: throwing %s still shows the screen', (what) => {
    mount(what);
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(document.querySelector('details')?.textContent).toContain(String(what)); // a real Error, so the details name it
  });

  it('I2: Reload stores the signature, disables itself as "Reloading..." and navigates once', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(sessionStorage.getItem(KEY)).toBe('TypeError: boom');
    const b = screen.getByRole('button', { name: 'Reloading...' }) as HTMLButtonElement;
    expect(b.getAttribute('aria-disabled')).toBe('true'); // the house Button marks disabled with aria-disabled and swallows clicks
    expect(replace).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    // the stored key must not flip this screen to "crash again" before the page unloads
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Copy error' })).toBeNull();
  });

  it('Reload from a path that starts with // (the app is served at any path) stays on this origin', () => {
    vi.unstubAllGlobals(); // `at` copies the current location, which beforeEach already replaced
    at(`${window.location.origin}//evil.test/x?job=1`); // absolute: jsdom refuses to set a cross-origin relative one
    expect(window.location.pathname).toBe('//evil.test/x');
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(replace).toHaveBeenCalledTimes(1);
    const target = replace.mock.calls[0][0] as string;
    expect(new URL(target, window.location.href).origin).toBe(window.location.origin);
  });

  it('Reload drops the place: a crash at /?tab=board&job=1 navigates to the bare path, not back into the job', () => {
    at('/?tab=board&job=1&run=3#x');
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(replace).toHaveBeenCalledExactlyOnceWith(`${window.location.origin}/`);
    expect(reload).not.toHaveBeenCalled();
  });

  it('I3: the same signature as the stored one shows "Still not working", details open, Copy error focused, Reload outline', () => {
    sessionStorage.setItem(KEY, 'TypeError: boom');
    mount();
    expect(screen.getByRole('heading', { name: 'Still not working' })).toBeTruthy();
    expect(screen.getByText('Reloading did not fix it. Nothing was lost; your data stays on this computer. Copy the error if you want to report it.')).toBeTruthy();
    expect((document.querySelector('details') as HTMLDetailsElement).open).toBe(true);
    expect(screen.getByRole('button', { name: 'Copy error' })).toBe(document.activeElement);
    expect(screen.getByRole('button', { name: 'Reload' }).dataset.variant).toBe('outline');
  });

  it('I3: a different stored signature shows the generic screen', () => {
    sessionStorage.setItem(KEY, 'TypeError: other');
    mount();
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeTruthy();
    expect((document.querySelector('details') as HTMLDetailsElement).open).toBe(false);
  });

  it('I4: a healthy child renders and storage is untouched', () => {
    const set = vi.spyOn(Storage.prototype, 'setItem');
    render(<AppErrorBoundary><p>fine</p></AppErrorBoundary>);
    expect(screen.getByText('fine')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(set).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
  });

  it('I5: throwing sessionStorage never breaks the screen, and Reload still navigates', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    mount();
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it('Copy error writes name, message and stack to the clipboard', () => {
    sessionStorage.setItem(KEY, 'TypeError: boom');
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Copy error' }));
    const text = writeText.mock.calls[0][0] as string;
    expect(text).toContain('TypeError: boom');
    expect(text).toContain('at ');
  });

  it('Copy error text is exactly "name: message" then the stack', () => {
    const e = new TypeError('boom'); e.stack = 'frame one\nframe two';
    sessionStorage.setItem(KEY, 'TypeError: boom');
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    mount(e);
    fireEvent.click(screen.getByRole('button', { name: 'Copy error' }));
    expect(writeText).toHaveBeenCalledWith('TypeError: boom\nframe one\nframe two');
  });

  it('an error with no stack shows its name and message in Details', () => {
    const e = new TypeError('boom'); e.stack = undefined;
    mount(e);
    expect(document.querySelector('pre')?.textContent).toBe('TypeError: boom');
  });

  it.each([
    ['a V8 stack that starts with the signature', 'TypeError: boom\n    at f (a.js:1:1)', 'TypeError: boom\n    at f (a.js:1:1)'],
    ['a frames-only (Firefox/Safari) stack', 'f@a.js:1:1\ng@b.js:2:2', 'TypeError: boom\nf@a.js:1:1\ng@b.js:2:2'],
    ['a V8 stack of an empty-message error (name only, no colon)', 'Error\n    at f (a.js:1:1)', 'Error\n    at f (a.js:1:1)'],
  ])('F5: %s gives one signature line in Details and in the copied text', (_n, stack, expected) => {
    const e = stack.startsWith('Error\n') ? new Error('') : new TypeError('boom'); e.stack = stack;
    sessionStorage.setItem(KEY, `${e.name}: ${e.message}`);
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    mount(e);
    expect(document.querySelector('pre')?.textContent).toBe(expected);
    fireEvent.click(screen.getByRole('button', { name: 'Copy error' }));
    expect(writeText).toHaveBeenCalledWith(expected);
  });

  it('F5: a frames-only stack whose first frame starts with the name of an empty-message error still gets the signature line', () => {
    class Custom extends Error {}
    const e = new Custom(''); e.name = 'Custom'; e.stack = 'Custom@a.js:1:1\ng@b.js:2:2';
    sessionStorage.setItem(KEY, `${e.name}: ${e.message}`);
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    mount(e);
    const expected = 'Custom: \nCustom@a.js:1:1\ng@b.js:2:2';
    expect(document.querySelector('pre')?.textContent).toBe(expected);
    fireEvent.click(screen.getByRole('button', { name: 'Copy error' }));
    expect(writeText).toHaveBeenCalledWith(expected);
  });

  it('F6: the alert holds the heading and lead, not the buttons or the stack', () => {
    const e = new TypeError('boom'); e.stack = 'TypeError: boom\n    at secretFrame (a.js:1:1)';
    mount(e);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Something went wrong');
    expect(alert.textContent).toContain('Nothing was lost');
    expect(alert.textContent).not.toContain('secretFrame');
    expect(alert.querySelector('details, button')).toBeNull();
  });

  it('F3: Box merges className into the outer div; ErrorScreen and EmptyScreen keep the plain markup', () => {
    const outer = (ui: React.ReactElement) => render(ui).container.firstElementChild as HTMLElement;
    expect(outer(<Box title="t" className="px-4">x</Box>).className).toContain('px-4');
    expect(outer(<Box title="t" className="px-4">x</Box>).className).not.toContain('px-10');
    for (const ui of [<ErrorScreen key="e" onRetry={() => undefined} />, <QueryClientProvider key="m" client={new QueryClient()}><EmptyScreen noProfile={false} onAdd={() => undefined} onSearch={() => undefined} /></QueryClientProvider>]) {
      const el = outer(ui);
      expect(el.className).toBe('flex min-h-0 flex-1 justify-center overflow-y-auto p-10 max-sm:p-4');
      expect(el.firstElementChild?.className).toBe('my-auto h-fit max-w-md min-w-0 rounded-xl border bg-card p-6 text-center shadow-sm');
      expect(el.querySelector('[role=alert]')).toBeNull();
      expect(el.firstElementChild?.firstElementChild?.tagName).toBe('H2');
    }
  });

  it('Copy error reads "Copied" once the clipboard write resolves', async () => {
    sessionStorage.setItem(KEY, 'TypeError: boom');
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Copy error' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
  });

  it('Copy error stays "Copy error" when the clipboard write is rejected', async () => {
    sessionStorage.setItem(KEY, 'TypeError: boom');
    const writeText = vi.fn().mockRejectedValue(new Error('denied')); // unhandled would fail the run
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Copy error' }));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Copy error' })).toBeTruthy();
  });

  it('Copy error with no clipboard (plain http) does not throw', () => {
    sessionStorage.setItem(KEY, 'TypeError: boom');
    vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });
    mount();
    const errors: unknown[] = [];
    const on = (e: ErrorEvent) => { errors.push(e.error); e.preventDefault(); }; // React reports a throwing handler on window
    window.addEventListener('error', on);
    fireEvent.click(screen.getByRole('button', { name: 'Copy error' }));
    window.removeEventListener('error', on);
    expect(errors).toEqual([]);
    expect(screen.getByRole('button', { name: 'Copy error' })).toBeTruthy();
  });
});
