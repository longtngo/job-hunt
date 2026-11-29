import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/setup';
import { renderWithClient } from '../../test/fixtures';
import { AddIntegrationDialog } from './AddIntegrationDialog';
import { toast } from 'sonner';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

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
const render = (start: 1 | 2, linkedinAdded = false) => {
  const onClose = vi.fn();
  return { onClose, ...renderWithClient(<AddIntegrationDialog start={start} linkedinAdded={linkedinAdded} onClose={onClose} />) };
};

describe('AddIntegrationDialog', () => {
  it('step 1 lists LinkedIn; Next goes to step 2 and starts the view', async () => {
    const log = serve();
    render(1);
    expect(screen.getByText('Step 1 of 2: choose a service')).toBeTruthy();
    expect((screen.getByRole('radio', { name: /LinkedIn/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText('Read LinkedIn job links, interviewer pages and your own profile.')).toBeTruthy();
    expect(log.starts).toBe(0);
    fireEvent.click(btn('Next'));
    expect(screen.getByText("Step 2 of 2: log in inside the app's own browser")).toBeTruthy();
    expect(screen.getByText(/This is a live view of the browser the app uses on the server/)).toBeTruthy();
    expect(screen.getByText('When LinkedIn shows your feed, this closes by itself.')).toBeTruthy();
    await waitFor(() => expect(log.starts).toBe(1));
  });

  it('step 1 with LinkedIn added: not selectable, "Already added.", Next disabled', () => {
    render(1, true);
    const radio = screen.getByRole('radio', { name: /LinkedIn/ }) as HTMLInputElement;
    expect([radio.disabled, radio.checked]).toEqual([true, false]);
    expect(screen.getByText('Already added.')).toBeTruthy();
    expect(btn('Next').getAttribute('aria-disabled')).toBe('true');
  });

  it('step 1 Cancel closes without starting anything', async () => {
    const log = serve();
    const { onClose } = render(1);
    fireEvent.click(btn('Cancel'));
    expect(onClose).toHaveBeenCalledOnce();
    expect(log.starts).toBe(0);
  });

  it('Skip: POSTs /integrations/linkedin and closes', async () => {
    const log = serve();
    const { onClose } = render(2);
    await screen.findByRole('img');
    fireEvent.click(btn('Skip: add my profile as PDF or text'));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(log.adds).toBe(1);
  });

  it('Skip that fails shows the error and stays open', async () => {
    serve();
    server.use(http.post('*/api/integrations/linkedin', () => HttpResponse.json({ message: 'Could not add.' }, { status: 500 })));
    const { onClose } = render(2);
    fireEvent.click(btn('Skip: add my profile as PDF or text'));
    expect((await screen.findByRole('alert')).textContent).toBe('Could not add.');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Cancel sends DELETE view', async () => {
    const log = serve();
    const { onClose, unmount } = render(2);
    await screen.findByRole('img');
    fireEvent.click(btn('Cancel'));
    expect(onClose).toHaveBeenCalledOnce();
    unmount(); // the parent unmounts the dialog on close
    await waitFor(() => expect(log.deletes).toBe(1));
  });

  it('step 2 stays open on Escape and on a click outside; Escape in the view goes to the page', async () => {
    const log = serve();
    const inputs: unknown[] = [];
    server.use(http.post(`${V}/input`, async ({ request }) => { inputs.push(await request.json()); return new HttpResponse(null, { status: 204 }); }));
    const { onClose, unmount } = render(2);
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

  it.each([
    ['Escape', () => fireEvent.keyDown(document.body, { key: 'Escape' })],
    ['a click outside', clickOutside],
  ])('step 1 still closes on %s (the same events the step 2 test sends)', async (_, dismiss) => {
    const { onClose } = render(1);
    await new Promise((r) => setTimeout(r, 10));
    dismiss();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('Back returns to step 1 and closes the view; no Back when LinkedIn is already added', async () => {
    const log = serve();
    render(2);
    await screen.findByRole('img');
    fireEvent.click(btn('Back'));
    expect(screen.getByText('Step 1 of 2: choose a service')).toBeTruthy();
    await waitFor(() => expect(log.deletes).toBe(1));
  });

  it('no Back when opened for an added LinkedIn', () => {
    serve();
    render(2, true);
    expect(has('Back')).toBe(false);
    expect(has('Cancel')).toBe(true);
  });

  it('logged-in shows LinkedIn connected with the name, and Read my profile / Not now', async () => {
    const log = serve({ seq: 1, viewId: 'v1', state: 'logged-in', name: '-Ann $x|[y]*' });
    const { onClose } = render(2);
    expect(await screen.findByText('LinkedIn connected')).toBeTruthy();
    expect(screen.getByText('Logged in as -Ann $x|[y]*')).toBeTruthy();
    expect(screen.getByText(/Read your LinkedIn profile now for fit scoring\? Optional: your resume is enough\./)).toBeTruthy();
    fireEvent.click(btn('Read my profile'));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(log.reads).toBe(1);
    expect(log.deletes).toBe(0);
  });

  it('Read my profile that fails shows the error and stays open', async () => {
    serve({ seq: 1, viewId: 'v1', state: 'logged-in', name: 'Ann' });
    server.use(http.post('*/api/integrations/linkedin/profile/read', () => HttpResponse.json({ message: 'Close the LinkedIn login first.' }, { status: 409 })));
    const { onClose } = render(2);
    fireEvent.click(await screen.findByRole('button', { name: 'Read my profile' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Close the LinkedIn login first.');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('logged-in without a name has no "Logged in as"; Not now closes without reading', async () => {
    const log = serve({ seq: 1, viewId: 'v1', state: 'logged-in' });
    const { onClose } = render(2);
    await screen.findByText('LinkedIn connected');
    expect(screen.queryByText(/Logged in as/)).toBeNull();
    fireEvent.click(btn('Not now'));
    expect(onClose).toHaveBeenCalledOnce();
    expect(log.reads).toBe(0);
  });
});

describe('a wizard write that fails after the page is gone', () => {
  beforeEach(() => vi.mocked(toast.error).mockClear());
  it.each([
    ['Skip', '*/api/integrations/linkedin', undefined, 'Skip: add my profile as PDF or text', "Couldn't add LinkedIn.", 'linkedin-add'],
    ['Read my profile', '*/api/integrations/linkedin/profile/read', { seq: 1, viewId: 'v1', state: 'logged-in' }, 'Read my profile', "Couldn't start reading your LinkedIn profile.", 'linkedin-read'],
  ] as const)('%s toasts once, under its own id', async (_n, path, frame, name, text, id) => {
    serve(frame);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let hits = 0;
    server.use(http.post(path, async () => { hits++; await gate; return HttpResponse.json({ message: 'boom' }, { status: 500 }); }));
    const { unmount } = render(2);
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
    ['Skip', '*/api/integrations/linkedin', undefined, 'Skip: add my profile as PDF or text'],
    ['Read my profile', '*/api/integrations/linkedin/profile/read', { seq: 1, viewId: 'v1', state: 'logged-in' }, 'Read my profile'],
  ] as const)('%s does not call onClose', async (_n, path, frame, name) => {
    serve(frame);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let hits = 0;
    server.use(http.post(path, async () => { hits++; await gate; return HttpResponse.json({}, { status: 202 }); }));
    const { onClose, unmount } = render(2);
    fireEvent.click(await screen.findByRole('button', { name }));
    await waitFor(() => expect(hits).toBe(1));
    unmount();
    release();
    await new Promise((r) => setTimeout(r, 100));
    expect(onClose).not.toHaveBeenCalled();
  });
});
