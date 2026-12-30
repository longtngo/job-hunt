import { act, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useKeptFocus } from './use-kept-focus';

function List({ start, jobs }: { start: boolean; jobs: string[] }) {
  return (
    <div {...useKeptFocus()}>
      {start && <button data-to-row>Start</button>}
      {jobs.map((id) => <article key={id} data-job-id={id} tabIndex={0}>{id}</article>)}
    </div>
  );
}
const frame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())));

it('Start goes a render before the rows it started: focus ends on the first row left', async () => {
  const { rerender } = render(<List start jobs={['1', '2', '3']} />);
  screen.getByRole('button').focus();
  rerender(<List start={false} jobs={['1', '2', '3']} />);
  await frame();
  expect(document.activeElement).toBe(screen.getByText('1'));
  rerender(<List start={false} jobs={['3']} />);
  await frame();
  expect(document.activeElement).toBe(screen.getByText('3'));
});
