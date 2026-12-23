import { act, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { AppSettings } from '../profile/ChatSettings';
import { renderWithClient } from '../../test/fixtures';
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

  it('a change reaches another mounted reader at once', () => {
    renderWithClient(createElement('div', null, createElement(AppSettings), createElement(Probe)));
    expect(screen.getByTestId('probe').textContent).toBe('hover');
    fireEvent.click(screen.getByRole('switch', { name: /^Always show the copy button/ }));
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
