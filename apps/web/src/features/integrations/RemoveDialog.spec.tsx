import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/setup';
import { renderWithClient } from '../../test/fixtures';
import { RemoveDialog } from './RemoveDialog';

describe('RemoveDialog', () => {
  it('a Remove that succeeds closes the dialog; one that fails keeps it open', async () => {
    let ok = false;
    server.use(http.delete('*/api/integrations/linkedin', () => (ok ? new HttpResponse(null, { status: 204 }) : HttpResponse.json({ message: 'boom' }, { status: 500 }))));
    const onClose = vi.fn();
    renderWithClient(<RemoveDialog chars={10} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect((await screen.findByRole('alert')).textContent).toBe('boom');
    expect(onClose).not.toHaveBeenCalled();
    ok = true;
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });
});

it('a Remove that succeeds after the dialog is gone does not call onClose (a reopened dialog stays open)', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let hits = 0;
  server.use(http.delete('*/api/integrations/linkedin', async () => { hits++; await gate; return new HttpResponse(null, { status: 204 }); }));
  const onClose = vi.fn();
  const { unmount } = renderWithClient(<RemoveDialog chars={10} onClose={onClose} />);
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(hits).toBe(1));
  unmount();
  release();
  await new Promise((r) => setTimeout(r, 100));
  expect(onClose).not.toHaveBeenCalled();
});
