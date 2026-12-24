import { render, screen, waitFor } from '@testing-library/react';
import { useKeepFocus } from './SettingRow';

const Box = ({ gone }: { gone: boolean }) => {
  const keep = useKeepFocus();
  return (
    <>
      <div ref={keep.ref}><section data-mark><h2 tabIndex={-1}>Part</h2>{!gone && <button type="button">Act</button>}</section></div>
      <input aria-label="elsewhere" />
    </>
  );
};

describe('useKeepFocus', () => {
  it('gives focus to the heading when the focused control goes', async () => {
    const { rerender } = render(<Box gone={false} />);
    screen.getByRole('button').focus();
    rerender(<Box gone />);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading')));
  });

  it('takes nothing from a person who has moved somewhere else meanwhile', async () => {
    const { rerender } = render(<Box gone={false} />);
    screen.getByRole('button').focus();
    screen.getByLabelText('elsewhere').focus();
    rerender(<Box gone />);
    await new Promise((r) => setTimeout(r, 20));
    expect(document.activeElement).toBe(screen.getByLabelText('elsewhere'));
  });
});
