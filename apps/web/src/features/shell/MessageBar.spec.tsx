import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from '@/lib/messages';
import { MessageBar } from './MessageBar';

afterEach(cleanup);

const page = () => render(<><section data-job-host><h2 data-job-title tabIndex={-1}>Engineer</h2><button>Snooze</button><input aria-label="Find" /></section><MessageBar /></>);
/** From `from`, into the message, and its own Dismiss pressed. */
const dismissFrom = async (from: HTMLElement) => {
  act(() => toast('Saved.'));
  act(() => from.focus());
  const off = screen.getByRole('button', { name: /dismiss/i });
  act(() => off.focus());
  await act(async () => { await new Promise((r) => setTimeout(r, 500)); }); // past the double-press guard
  fireEvent.click(off);
};

it('a message gone never puts focus back on a button, which a second Enter would press: the heading takes it', async () => {
  page();
  await dismissFrom(screen.getByRole('button', { name: 'Snooze' }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading')));
});

it('and goes back to a text box it came from', async () => {
  page();
  await dismissFrom(screen.getByRole('textbox', { name: 'Find' }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Find' })));
});
