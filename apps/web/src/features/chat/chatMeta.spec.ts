import { act, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { ChatSettings } from '../profile/ChatSettings';
import { setChatMeta, useChatMeta } from './chatMeta';

const Probe = () => createElement('output', { 'data-testid': 'probe' }, useChatMeta());

afterEach(() => { vi.restoreAllMocks(); setChatMeta('hover'); localStorage.clear(); }); // a working save clears any unsaved choice

describe('chatMeta', () => {
  it('unknown value reads hover', () => {
    localStorage.setItem('jh.chatMeta', 'x');
    render(createElement(Probe));
    expect(screen.getByTestId('probe').textContent).toBe('hover');
  });

  it('throwing storage reads hover', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    render(createElement(Probe));
    expect(screen.getByTestId('probe').textContent).toBe('hover');
    expect(() => act(() => setChatMeta('always'))).not.toThrow();
  });

  it('the preview shows your message in the real grey bubble with its copy icon', () => {
    render(createElement(ChatSettings));
    const bubble = screen.getByText('Have I done anything like their event-sourcing work?').closest('div')!;
    expect(bubble.className).toContain('max-w-[85%]');
    expect(bubble.className).toContain('[overflow-wrap:anywhere]');
    expect(bubble.className).toContain('bg-muted');
    expect(bubble.className).not.toContain('bg-primary');
    expect(screen.getByRole('group', { name: 'Preview' }).querySelector('svg.lucide-copy')).toBeTruthy();
  });

  it('a change reaches another mounted reader at once', () => {
    render(createElement('div', null, createElement(ChatSettings), createElement(Probe)));
    expect(screen.getByTestId('probe').textContent).toBe('hover');
    fireEvent.click(screen.getByRole('radio', { name: /^Always/ }));
    expect(screen.getByTestId('probe').textContent).toBe('always');
    expect(localStorage.getItem('jh.chatMeta')).toBe('always');
  });
});

describe('chatMeta with storage blocked', () => {
  it('Always sticks for the session', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    render(createElement(Probe));
    act(() => setChatMeta('always'));
    expect(screen.getByTestId('probe').textContent).toBe('always');
    act(() => setChatMeta('hover'));
    expect(screen.getByTestId('probe').textContent).toBe('hover');
  });
});

describe('the settings preview', () => {
  const meta = (side: string) => screen.getByRole('group', { name: 'Preview' }).querySelector(`[data-side="${side}"]`)!;
  it('is the real message meta: answer copy then time, yours time then copy', () => {
    render(createElement(ChatSettings));
    const kinds = (el: Element) => [...el.children].map((c) => (c.tagName === 'TIME' ? 'time' : 'copy'));
    expect(kinds(meta('assistant'))).toEqual(['copy', 'time']);
    expect(kinds(meta('user'))).toEqual(['time', 'copy']);
  });
  it('follows the radio: hidden until hover, then always visible', () => {
    render(createElement(ChatSettings));
    expect(meta('user').className).toContain('opacity-0');
    expect(meta('user').closest('.group\\/msg')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /^Always/ }));
    expect(meta('user').className).not.toContain('opacity-0');
    expect(meta('assistant').className).not.toContain('opacity-0');
  });
});

describe('chatMeta when only saving fails', () => {
  it('the choice sticks and can be changed back', async () => {
    vi.resetModules();
    const m = await import('./chatMeta');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    const P = () => createElement('output', { 'data-testid': 'probe' }, m.useChatMeta());
    render(createElement(P));
    act(() => m.setChatMeta('always'));
    expect(screen.getByTestId('probe').textContent).toBe('always');
    act(() => m.setChatMeta('hover'));
    expect(screen.getByTestId('probe').textContent).toBe('hover');
  });
});
