import { act, fireEvent, render, screen } from '@testing-library/react';
import { holdUnload, leave, LeaveDialog, useUnsaved } from './leave';

const asks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
const Form = () => { useUnsaved(true, { name: 'Scoring', save: async () => true, discard: () => undefined }); return <LeaveDialog />; };

// Discard clears every form before it goes on; what it goes on to is where the tab's question is read.
it.each([['words held elsewhere keep the tab asking', true], ['nothing held: the tab stops asking at once', false]])('Discard: %s', (_n, held) => {
  const view = render(<Form />);
  holdUnload('notes:1', held);
  let asked: boolean | undefined;
  act(() => leave(() => { asked = asks(); }));
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  expect(asked).toBe(held);
  holdUnload('notes:1', false);
  view.unmount();
});
