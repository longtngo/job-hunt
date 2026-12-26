import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { GreenhouseIntegration } from '@jh/shared';
import { server } from '../../test/setup';
import { renderWithClient } from '../../test/fixtures';
import { GreenhouseRow } from './GreenhouseRow';
import { toast } from '@/lib/messages';

vi.mock('@/lib/messages', async (orig) => ({ ...await orig<typeof import('@/lib/messages')>(), toast: { error: vi.fn() } }));

const NOW = Date.now();
const gh = (o: Partial<GreenhouseIntegration> = {}): GreenhouseIntegration => ({ added: true, login: { state: 'ok', at: NOW - 3_600_000 }, task: null, view: 'none', ...o });
const btn = (name: string) => screen.getByRole('button', { name });
/** Presses the row's button; Remove asks first, so its question is answered too. */
const press = (name: string) => { fireEvent.click(btn(name)); if (name === 'Remove') fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' })); };
const has = (name: string) => screen.queryByRole('button', { name }) != null;
const HELP = 'Logging out of Greenhouse does not log you out of Google or Apple.';
const render = (o: Partial<GreenhouseIntegration> = {}, onLogin = vi.fn()) => ({ onLogin, ...renderWithClient(<GreenhouseRow gh={gh(o)} filled onLogin={onLogin} />) });
/** Records the calls to a path (with the app's header) and answers with the status. */
const spy = (method: 'post' | 'delete', path: string, status = 200, message = 'x') => {
  const hits: string[] = [];
  server.use(http[method](`*/api/integrations/greenhouse${path}`, ({ request }) => { hits.push(request.headers.get('x-job-hunt') === '1' ? 'sent' : 'NO HEADER'); return status < 400 ? HttpResponse.json({}, { status }) : HttpResponse.json({ message }, { status }); }));
  return hits;
};

describe('GreenhouseRow', () => {
  it('logged in: chip, checked time, Log in again / Check now / Log out / Remove, the Google-or-Apple help, no profile', () => {
    render();
    expect(screen.getByText('Logged in.').parentElement!.textContent).toMatch(/^Logged in\. Checked /);
    expect(['Log in again', 'Check now', 'Log out', 'Remove'].every(has)).toBe(true);
    expect(has('Log in')).toBe(false);
    expect(screen.getByText(HELP)).toBeTruthy();
    expect(screen.getByText('Signs in to Greenhouse as you, so Greenhouse can fill in your details and resume on its forms.')).toBeTruthy();
    expect(screen.queryByText(/profile/i)).toBeNull();
    expect(btn('Log in again').className).not.toMatch(/bg-primary/);
  });

  it('expired: amber callout, filled Log in', () => {
    render({ login: { state: 'expired', at: NOW } });
    expect(screen.getByText('Login ran out.')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/^Login ran out\. Greenhouse signed the app's browser out \(it asked to sign in at .+\)\. Until you log in again, Apply for me fills Greenhouse forms itself\.$/);
    expect(btn('Log in').className).toMatch(/bg-primary/);
    expect(has('Check now') && has('Log out') && has('Remove')).toBe(true);
    expect(screen.getByText(HELP)).toBeTruthy();
  });

  it('no login: chip, Log in and Remove only, no help text', () => {
    const { onLogin } = render({ login: { state: 'none', at: null } });
    expect(screen.getByText('Not logged in.').parentElement!.textContent).toBe('Not logged in. Apply for me fills Greenhouse forms itself, without your Greenhouse profile.');
    expect(has('Log in again') || has('Check now') || has('Log out')).toBe(false);
    expect(has('Remove')).toBe(true);
    expect(screen.queryByText(HELP)).toBeNull();
    fireEvent.click(btn('Log in'));
    expect(onLogin).toHaveBeenCalledOnce();
  });

  describe('Apply for me off', () => {
    const off = () => server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, enabled: false, needsYou: 0 })));
    it('expired: the callout stops at the sign-out; Apply for me is not named', async () => {
      off();
      render({ login: { state: 'expired', at: NOW } });
      await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/^Login ran out\. Greenhouse signed the app's browser out \(it asked to sign in at .+\)\.$/));
    });
    it('the intro does not say it fills forms', async () => {
      off();
      render();
      expect(await screen.findByText("Signs in to Greenhouse as you in the app's own browser.")).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/fill/);
    });
    it('no login: says "Not logged in." only', async () => {
      off();
      render({ login: { state: 'none', at: null } });
      await waitFor(() => expect(screen.getByText('Not logged in.').parentElement!.textContent).toBe('Not logged in.'));
      expect(screen.queryByText(/Apply for me/)).toBeNull();
    });
  });

  it('Remove asks first: it signs out and has no Undo; Cancel sends nothing', async () => {
    const hits = spy('delete', '');
    render();
    fireEvent.click(btn('Remove'));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain("Remove Greenhouse?Logs the app's browser out of Greenhouse and takes it off this page. Apply for me then fills Greenhouse forms itself.");
    await new Promise((r) => setTimeout(r, 50));
    expect(hits).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(hits).toEqual([]);
  });

  it('Log in again opens the login', () => {
    const { onLogin } = render();
    fireEvent.click(btn('Log in again'));
    expect(onLogin).toHaveBeenCalledOnce();
  });

  it('a failed check shows its message; a running check says Checking… and disables Check now', () => {
    const { unmount } = render({ task: { running: false, error: "Couldn't check the Greenhouse login." } });
    expect(screen.getByText("Couldn't check the Greenhouse login.")).toBeTruthy();
    unmount();
    render({ task: { running: true, error: 'stale' } });
    expect(btn('Checking…').getAttribute('aria-disabled')).toBe('true');
    expect(screen.queryByText('stale')).toBeNull();
  });

  it.each([
    ['Check now', 'post', '/check', "The check failed."],
    ['Log out', 'post', '/logout', "Couldn't log out of Greenhouse. Try again."],
    ['Remove', 'delete', '', "Couldn't remove Greenhouse. Try again."],
  ] as const)('%s sends its request; a 500 shows its message inline', async (name, method, path, message) => {
    const ok = spy(method, path);
    const { unmount } = render();
    press(name);
    await waitFor(() => expect(ok).toEqual(['sent']));
    unmount();
    spy(method, path, 500, message);
    render();
    press(name);
    expect((await screen.findByRole('alert')).textContent).toBe(message);
  });

  it('Check now refused (409) while an apply run holds the browser shows the server message inline', async () => {
    const msg = 'An apply run is using the browser. Try again when it ends.';
    spy('post', '/check', 409, msg);
    render();
    fireEvent.click(btn('Check now'));
    expect((await screen.findByRole('alert')).textContent).toBe(msg);
  });

  it('one action failing leaves the others working, and a later success clears the message', async () => {
    const out = spy('post', '/logout', 500, "Couldn't log out of Greenhouse. Try again.");
    const check = spy('post', '/check', 202);
    render();
    fireEvent.click(btn('Log out'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(btn('Check now'));
    await waitFor(() => expect(check).toEqual(['sent']));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(out).toEqual(['sent']);
    expect(has('Log out') && has('Remove')).toBe(true);
  });

  it.each([
    ['Check now', 'post', '/check', "Couldn't check the Greenhouse login."],
    ['Log out', 'post', '/logout', "Couldn't log out of Greenhouse. Try again."],
    ['Remove', 'delete', '', "Couldn't remove Greenhouse. Try again."],
  ] as const)('%s failing after the row is gone toasts its message', async (name, method, path, lost) => {
    vi.mocked(toast.error).mockClear();
    server.use(http[method](`*/api/integrations/greenhouse${path}`, async () => { await new Promise((r) => setTimeout(r, 50)); return HttpResponse.json({ message: 'boom' }, { status: 500 }); }));
    const { unmount } = render();
    press(name);
    unmount();
    await waitFor(() => expect(vi.mocked(toast.error).mock.calls.map((c) => c[0])).toEqual([lost]));
  });
});
