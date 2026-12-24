import { ThemeProvider } from 'next-themes';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { openProfileMenu } from '../../test/fixtures';
import { ProfileMenu } from './ProfileMenu';

const tick = () => new Promise((r) => setTimeout(r, 0)); // Radix defers its focus moves
const key = async (el: Element, k: string) => { fireEvent.keyDown(el, { key: k }); await act(tick); };
const mount = (o: Partial<React.ComponentProps<typeof ProfileMenu>> = {}) => {
  const props = { name: null, current: false, onProfile: vi.fn(), onIntegrations: vi.fn(), ...o };
  render(<ThemeProvider attribute="class" scriptProps={{ type: 'application/json' }} defaultTheme="system" enableSystem disableTransitionOnChange><ProfileMenu {...props} /></ThemeProvider>);
  return props;
};
const radio = (name: string) => screen.getByRole('menuitemradio', { name });


describe('ProfileMenu', () => {
  it('without a name the trigger is a person icon named "Profile menu"', () => {
    mount();
    const t = screen.getByRole('button', { name: 'Profile menu' });
    expect(t.querySelector('svg')).not.toBeNull();
    expect(t.textContent).toBe('');
  });

  it('with a name the trigger shows its initial and carries the name', () => {
    mount({ name: 'Ada Lovelace' });
    const t = screen.getByRole('button', { name: 'Profile menu, Ada Lovelace' });
    expect(t.textContent).toBe('A');
    expect(t.querySelector('svg')).toBeNull();
  });

  it('a named trigger stays pine while its menu is open (no open-state background that replaces it)', async () => {
    mount({ name: 'Ada Lovelace' });
    const t = screen.getByRole('button', { name: 'Profile menu, Ada Lovelace' });
    expect(t.className).toMatch(/(^| )bg-primary( |$)/);
    await openProfileMenu();
    expect(t.getAttribute('aria-expanded')).toBe('true');
    // jsdom has no stylesheet: a class that sets another background or text colour when open is what turned it grey in Chrome.
    expect(t.className).not.toMatch(/aria-expanded:(bg|text)-/);
  });

  it('a name with no letter, digit or emoji falls to the person icon and no header', async () => {
    mount({ name: '---' });
    expect(screen.getByRole('button', { name: 'Profile menu' }).textContent).toBe('');
    await openProfileMenu();
    expect(screen.queryByText('From your LinkedIn login')).toBeNull();
  });

  it('aria-current="page" only while Profile & settings is the current page', () => {
    mount({ current: true });
    expect(screen.getByRole('button', { name: 'Profile menu' }).getAttribute('aria-current')).toBe('page');
  });
  it('no aria-current when it is not the current page', () => {
    mount();
    expect(screen.getByRole('button', { name: 'Profile menu' }).hasAttribute('aria-current')).toBe(false);
  });

  it('the ring shows while current, and not while neither current nor open', () => {
    mount({ current: true });
    expect(screen.getByRole('button', { name: 'Profile menu' }).className).toMatch(/(^| )ring-2( |$)/);
  });
  it('no ring while closed and not current', () => {
    mount();
    expect(screen.getByRole('button', { name: 'Profile menu' }).className).not.toMatch(/(^| )ring-2( |$)/);
  });
  it('open: the trigger carries data-state=open with the open-ring class', async () => {
    mount();
    const t = screen.getByRole('button', { name: 'Profile menu' });
    expect(t.getAttribute('data-state')).toBe('closed');
    await openProfileMenu();
    expect(t.getAttribute('data-state')).toBe('open');
    expect(t.className).toContain('data-[state=open]:ring-2');
  });
  it('the theme switch is a group named Theme', async () => {
    mount();
    await openProfileMenu();
    expect(screen.getByRole('group', { name: 'Theme' })).toBeTruthy();
  });

  it('opens with both pages; the header shows only with a name', async () => {
    mount({ name: 'Ada Lovelace' });
    const menu = await openProfileMenu();
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Profile & settings', 'Integrations', 'Keyboard shortcuts?']);
    expect(menu.textContent).toContain('Ada Lovelace');
    expect(screen.getByText('Ada Lovelace').getAttribute('title')).toBe('Ada Lovelace');
    expect(screen.getByText('From your LinkedIn login')).toBeTruthy();
  });

  it('unnamed: no header', async () => {
    mount();
    await openProfileMenu();
    expect(screen.queryByText('From your LinkedIn login')).toBeNull();
  });

  it('Profile & settings calls onProfile and closes the menu', async () => {
    const p = mount();
    await openProfileMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Profile & settings' }));
    expect(p.onProfile).toHaveBeenCalledTimes(1);
    expect(p.onIntegrations).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });

  it('Integrations calls onIntegrations and closes the menu', async () => {
    const p = mount();
    await openProfileMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Integrations' }));
    expect(p.onIntegrations).toHaveBeenCalledTimes(1);
    expect(p.onProfile).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });

  it('without onIntegrations there is no Integrations item', async () => {
    mount({ onIntegrations: undefined });
    await openProfileMenu();
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Profile & settings', 'Keyboard shortcuts?']);
  });

  it('System is checked by default; Dark applies at once and the menu stays open; Light removes it', async () => {
    mount();
    await openProfileMenu();
    expect(radio('System').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(radio('Dark'));
    await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(true));
    expect(radio('Dark').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.click(radio('Light'));
    await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(false));
    expect(radio('Light').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('menu')).toBeTruthy();
  });

  it('ArrowRight/ArrowLeft move between Light, Dark and System, wrapping at the ends', async () => {
    mount();
    await openProfileMenu();
    act(() => radio('Light').focus());
    await key(radio('Light'), 'ArrowRight');
    expect(document.activeElement).toBe(radio('Dark'));
    await key(radio('Dark'), 'ArrowRight');
    expect(document.activeElement).toBe(radio('System'));
    await key(radio('System'), 'ArrowRight');
    expect(document.activeElement).toBe(radio('Light'));
    await key(radio('Light'), 'ArrowLeft');
    expect(document.activeElement).toBe(radio('System'));
    await key(radio('System'), 'ArrowLeft');
    expect(document.activeElement).toBe(radio('Dark'));
  });

  it('an arrow pressed with focus outside the switch moves nothing', async () => {
    mount();
    await openProfileMenu();
    const item = screen.getByRole('menuitem', { name: 'Profile & settings' });
    act(() => item.focus());
    await key(screen.getByRole('menuitemradio', { name: 'Dark' }).parentElement as HTMLElement, 'ArrowRight');
    expect(document.activeElement).toBe(item);
  });
});
