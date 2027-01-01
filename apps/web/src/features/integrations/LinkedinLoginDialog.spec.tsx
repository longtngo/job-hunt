import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/setup';
import { renderWithClient } from '../../test/fixtures';
import { LinkedinLoginDialog } from './LinkedinLoginDialog';
import { toast } from '@/lib/messages';

vi.mock('@/lib/messages', async (orig) => ({ ...await orig<typeof import('@/lib/messages')>(), toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const V = '*/api/integrations/linkedin/view';
// Unmount while this test's handlers still answer: a view start still in flight is closed once it answers, and that
// DELETE must not land in the next test.
afterEach(async () => { cleanup(); await new Promise((r) => setTimeout(r, 50)); });
const btn = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const has = (name: string) => screen.queryByRole('button', { name }) != null;
/** A click on the scrim: Radix takes a primary-button pointerdown outside as dismissal once the click follows. */
const clickOutside = () => {
  const scrim = document.querySelector('[data-slot="dialog-overlay"]') as HTMLElement;
  fireEvent.pointerDown(scrim, { button: 0 });
  fireEvent.click(scrim);
};

/** A view that opens and then waits (204s); records starts, deletes, adds and profile reads. */
function serve(frame: object = { seq: 1, viewId: 'v1', state: 'open', jpeg: 'AAAA', path: '/login' }) {
  const log = { starts: 0, deletes: 0, adds: 0, reads: 0 };
  let first = true;
  server.use(
    http.post(V, () => { log.starts++; return HttpResponse.json({}); }),
    http.delete(V, () => { log.deletes++; return HttpResponse.json({}); }),
    http.get(`${V}/frame`, () => {
      if (!first) return new HttpResponse(null, { status: 204 });
      first = false;
      return HttpResponse.json(frame);
    }),
    http.post('*/api/integrations/linkedin', ({ request }) => { if (request.headers.get('x-job-hunt') === '1') log.adds++; return HttpResponse.json({}); }),
    http.post('*/api/integrations/linkedin/profile/read', () => { log.reads++; return HttpResponse.json({}, { status: 202 }); }),
  );
  return log;
}
const render = (added = false) => {
  const onClose = vi.fn();
  return { onClose, ...renderWithClient(<LinkedinLoginDialog added={added} onClose={onClose} />) };
};

describe('LinkedinLoginDialog', () => {
  it('starts the view at once, and offers Skip only while LinkedIn is not added', async () => {
    const log = serve();
    render();
    expect(screen.getByText(/^This is the app's own browser, live\./)).toBeTruthy();
    expect(screen.getByText('When LinkedIn shows your feed, this closes by itself.')).toBeTruthy();
    expect(has('Skip, and add my profile as a PDF or text')).toBe(true);
    await waitFor(() => expect(log.starts).toBe(1));
    cleanup();
    render(true);
    expect([has('Skip, and add my profile as a PDF or text'), has('Cancel')]).toEqual([false, true]);
  });

  it('left another way than by its own buttons (the page is gone), the login says it was closed; Cancel says nothing', async () => {
    serve();
    vi.mocked(toast).mockClear();
    const a = render();
    await screen.findByRole('img');
    fireEvent.click(btn('Cancel'));
    a.unmount();
    await new Promise((r) => setTimeout(r, 20));
    expect(toast).not.toHaveBeenCalled();
    cleanup();
    serve();
    const b = render();
    await screen.findByRole('img');
    b.unmount();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('The LinkedIn login was closed, because you left the page.', { id: 'login-left' }));
  });

  it('Skip: POSTs /integrations/linkedin and closes', async () => {
    const log = serve();
    const { onClose } = render();
    await screen.findByRole('img');
    fireEvent.click(btn('Skip, and add my profile as a PDF or text'));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(log.adds).toBe(1);
  });

  it('Skip that fails shows the error and stays open', async () => {
    serve();
    server.use(http.post('*/api/integrations/linkedin', () => HttpResponse.json({ message: 'Could not add.' }, { status: 500 })));
    const { onClose } = render();
    fireEvent.click(btn('Skip, and add my profile as a PDF or text'));
    expect((await screen.findByRole('alert')).textContent).toBe('Could not add.');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Cancel sends DELETE view', async () => {
    const log = serve();
    const { onClose, unmount } = render();
    await screen.findByRole('img');
    fireEvent.click(btn('Cancel'));
    expect(onClose).toHaveBeenCalledOnce();
    unmount(); // the parent unmounts the dialog on close
    await waitFor(() => expect(log.deletes).toBe(1));
  });

  it('stays open on Escape and on a click outside; Escape in the view goes to the page', async () => {
    const log = serve();
    const inputs: unknown[] = [];
    server.use(http.post(`${V}/input`, async ({ request }) => { inputs.push(await request.json()); return new HttpResponse(null, { status: 204 }); }));
    const { onClose, unmount } = render();
    await screen.findByRole('img');
    await new Promise((r) => setTimeout(r, 10)); // Radix registers its outside-click listener a tick after open
    const view = screen.getByLabelText('LinkedIn page: click and type here');
    fireEvent.keyDown(view, { key: 'Escape' });
    fireEvent.keyDown(document.body, { key: 'Escape' });
    clickOutside();
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(inputs).toEqual([{ type: 'key', key: 'Escape' }]));
    fireEvent.click(btn('Close'));
    expect(onClose).toHaveBeenCalledOnce();
    expect(log.deletes).toBe(0); // nothing before the close ended the view
    unmount(); // the parent unmounts on close
    await waitFor(() => expect(log.deletes).toBe(1));
  });

  it('logged-in shows LinkedIn connected with the name, and Read my profile / Not now', async () => {
    const log = serve({ seq: 1, viewId: 'v1', state: 'logged-in', name: '-Ann $x|[y]*' });
    const { onClose } = render();
    expect(await screen.findByText('LinkedIn is connected')).toBeTruthy();
    expect(screen.getByText('Logged in as -Ann $x|[y]*.')).toBeTruthy();
    expect(screen.getByText(/Read your profile now, so that scoring knows more than your resume says\?/)).toBeTruthy();
    fireEvent.click(btn('Read my profile'));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(log.reads).toBe(1);
    expect(log.deletes).toBe(0);
  });

  it('Read my profile that fails shows the error and stays open', async () => {
    serve({ seq: 1, viewId: 'v1', state: 'logged-in', name: 'Ann' });
    server.use(http.post('*/api/integrations/linkedin/profile/read', () => HttpResponse.json({ message: 'Close the LinkedIn login first.' }, { status: 409 })));
    const { onClose } = render();
    fireEvent.click(await screen.findByRole('button', { name: 'Read my profile' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Close the LinkedIn login first.');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('logged-in without a name has no "Logged in as"; Not now closes without reading', async () => {
    const log = serve({ seq: 1, viewId: 'v1', state: 'logged-in' });
    const { onClose } = render();
    await screen.findByText('LinkedIn is connected');
    expect(screen.queryByText(/Logged in as/)).toBeNull();
    fireEvent.click(btn('Not now'));
    expect(onClose).toHaveBeenCalledOnce();
    expect(log.reads).toBe(0);
  });
});

describe('a wizard write that fails after the page is gone', () => {
  beforeEach(() => vi.mocked(toast.error).mockClear());
  it.each([
    ['Skip', '*/api/integrations/linkedin', undefined, 'Skip, and add my profile as a PDF or text', "Couldn't add LinkedIn.", 'linkedin-add'],
    ['Read my profile', '*/api/integrations/linkedin/profile/read', { seq: 1, viewId: 'v1', state: 'logged-in' }, 'Read my profile', "Couldn't start reading your LinkedIn profile.", 'linkedin-read'],
  ] as const)('%s toasts once, under its own id', async (_n, path, frame, name, text, id) => {
    serve(frame);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let hits = 0;
    server.use(http.post(path, async () => { hits++; await gate; return HttpResponse.json({ message: 'boom' }, { status: 500 }); }));
    const { unmount } = render();
    fireEvent.click(await screen.findByRole('button', { name }));
    await waitFor(() => expect(hits).toBe(1));
    unmount();
    release();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(text, { id }));
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
});

describe('a wizard write that succeeds after the dialog is gone', () => {
  // The user may have reopened the wizard meanwhile: a late success must not close the new one.
  it.each([
    ['Skip', '*/api/integrations/linkedin', undefined, 'Skip, and add my profile as a PDF or text'],
    ['Read my profile', '*/api/integrations/linkedin/profile/read', { seq: 1, viewId: 'v1', state: 'logged-in' }, 'Read my profile'],
  ] as const)('%s does not call onClose', async (_n, path, frame, name) => {
    serve(frame);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let hits = 0;
    server.use(http.post(path, async () => { hits++; await gate; return HttpResponse.json({}, { status: 202 }); }));
    const { onClose, unmount } = render();
    fireEvent.click(await screen.findByRole('button', { name }));
    await waitFor(() => expect(hits).toBe(1));
    unmount();
    release();
    await new Promise((r) => setTimeout(r, 100));
    expect(onClose).not.toHaveBeenCalled();
  });
});
