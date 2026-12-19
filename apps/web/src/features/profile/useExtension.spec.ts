import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { createElement, type ReactNode } from 'react';
import { server } from '../../test/setup';
import { testQueryClient } from '../../test/fixtures';
import { useExtension } from './useExtension';

const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: testQueryClient() }, children);
const chrome = { mobile: false, brands: [{ brand: 'Chromium', version: '130' }] };
const setUa = (v: unknown) => Object.defineProperty(navigator, 'userAgentData', { value: v, configurable: true });
const reply = (over: Record<string, unknown> = {}, init: Partial<MessageEventInit> = {}) => act(() => {
  window.dispatchEvent(new MessageEvent('message', { data: { type: 'jh-ext-here', version: '1.0.0', hash: 'abc', connected: true, ...over }, origin: window.location.origin, source: window, ...init }));
});
const hellos = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.filter((c) => (c[0] as { type?: string })?.type === 'jh-ext-hello').length;

let post: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.stubGlobal('__EXT_HASH__', 'abc');
  vi.stubGlobal('__EXT_VERSION__', '1.0.0');
  setUa(chrome);
  post = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  // @ts-expect-error remove the per-test stub
  delete navigator.userAgentData;
});

describe('useExtension', () => {
  it('says hello on mount and is checking, then not-installed after 2 s without a reply', () => {
    const { result } = renderHook(() => useExtension(), { wrapper });
    expect(hellos(post)).toBe(1);
    expect(result.current.state).toBe('checking');
    act(() => { vi.advanceTimersByTime(1999); });
    expect(result.current.state).toBe('checking');
    act(() => { vi.advanceTimersByTime(1); });
    expect(result.current.state).toBe('not-installed');
  });

  it('a late reply moves not-installed to connect', () => {
    const { result } = renderHook(() => useExtension(), { wrapper });
    act(() => { vi.advanceTimersByTime(2500); });
    reply({ connected: false });
    expect(result.current.state).toBe('connect');
  });

  it('connected, with the installed version, from a reply', () => {
    const { result } = renderHook(() => useExtension(), { wrapper });
    reply({ version: '1.2.3' });
    expect(result.current).toMatchObject({ state: 'connected', version: '1.2.3', update: false });
  });

  it('update when the hash differs; none when equal', () => {
    const { result } = renderHook(() => useExtension(), { wrapper });
    reply({ hash: 'old' });
    expect(result.current.update).toBe(true);
    reply({ hash: 'abc' });
    expect(result.current.update).toBe(false);
  });

  it.each([
    ['installed is newer (a rollback or a dev build)', '2026.12.4', '2026.12.3', false],
    ['installed is older', '2026.12.3', '2026.12.4', true],
    ['same version, different build (same-version line)', '2026.12.3', '2026.12.3', true],
    ['numeric, not text, compare: 2026.12.10 is newer than 2026.12.9', '2026.12.10', '2026.12.9', false],
    ['an unparseable version falls back to the hash rule', 'dev', '2026.12.3', true],
  ])('hash differs and %s', (_n, installed, app, update) => {
    vi.stubGlobal('__EXT_VERSION__', app);
    const { result } = renderHook(() => useExtension(), { wrapper });
    reply({ version: installed, hash: 'old' });
    expect(result.current).toMatchObject({ state: 'connected', update });
  });

  it('an equal hash is never an update, whatever the versions', () => {
    vi.stubGlobal('__EXT_VERSION__', '2026.12.4');
    const { result } = renderHook(() => useExtension(), { wrapper });
    reply({ version: '2026.12.3', hash: 'abc' });
    expect(result.current.update).toBe(false);
  });

  it('ignores a here from another source or origin (I16)', () => {
    const { result } = renderHook(() => useExtension(), { wrapper });
    reply({}, { source: null });
    reply({}, { origin: 'https://evil.example' });
    reply({ type: 'jh-ext-hello' });
    expect(result.current.state).toBe('checking');
    act(() => { vi.advanceTimersByTime(2000); });
    reply({}, { source: null });
    reply({}, { origin: 'https://evil.example' });
    expect(result.current.state).toBe('not-installed');
  });

  it('desktop when health has shell, ahead of the handshake', async () => {
    vi.useRealTimers();
    server.use(http.get('*/api/health', () => HttpResponse.json({ shell: {} })));
    const { result } = renderHook(() => useExtension(), { wrapper });
    reply();
    await waitFor(() => expect(result.current.state).toBe('desktop'));
  });

  it.each([['missing', undefined], ['mobile', { ...chrome, mobile: true }], ['not Chromium', { mobile: false, brands: [{ brand: 'Firefox', version: '1' }] }]])('unsupported when userAgentData is %s (I12)', (_n, ua) => {
    setUa(ua);
    const { result } = renderHook(() => useExtension(), { wrapper });
    reply();
    expect(result.current.state).toBe('unsupported');
  });

  it('no-zip when __EXT_HASH__ is null', () => {
    vi.stubGlobal('__EXT_HASH__', null);
    const { result } = renderHook(() => useExtension(), { wrapper });
    reply({ hash: 'zzz' });
    expect(result.current.state).toBe('no-zip');
    expect(result.current.update).toBe(false);
  });

  it('focus and visibilitychange within 250 ms post one hello; later ones post again', () => {
    renderHook(() => useExtension(), { wrapper });
    expect(hellos(post)).toBe(1);
    act(() => { vi.advanceTimersByTime(300); window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
    expect(hellos(post)).toBe(2);
    act(() => { vi.advanceTimersByTime(100); window.dispatchEvent(new Event('focus')); });
    expect(hellos(post)).toBe(2);
    act(() => { vi.advanceTimersByTime(200); window.dispatchEvent(new Event('focus')); });
    expect(hellos(post)).toBe(3);
  });

  it('a hidden page does not say hello on visibilitychange', () => {
    renderHook(() => useExtension(), { wrapper });
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => { vi.advanceTimersByTime(300); document.dispatchEvent(new Event('visibilitychange')); });
    expect(hellos(post)).toBe(1);
  });

  it('a re-check keeps the current state on screen and the next reply replaces it', () => {
    const { result } = renderHook(() => useExtension(), { wrapper });
    reply({ connected: false });
    act(() => { vi.advanceTimersByTime(300); window.dispatchEvent(new Event('focus')); });
    expect(result.current.state).toBe('connect');
    act(() => { vi.advanceTimersByTime(5000); });
    expect(result.current.state).toBe('connect');
    reply({ connected: true });
    expect(result.current.state).toBe('connected');
  });

  it('connect posts jh-ext-open to this origin', () => {
    const { result } = renderHook(() => useExtension(), { wrapper });
    act(() => result.current.connect());
    expect(post).toHaveBeenCalledWith({ type: 'jh-ext-open' }, window.location.origin);
  });
});
