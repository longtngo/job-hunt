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

it('a button that names a row by its place gives focus to the row that comes to stand there', async () => {
  const List2 = ({ jobs, on }: { jobs: string[]; on: boolean }) => <div {...useKeptFocus()}>{jobs.map((id) => <article key={id} data-job-id={id} tabIndex={0}>{id}</article>)}{on && <button data-to-row={1}>Close</button>}</div>;
  const { rerender } = render(<List2 on jobs={['1', '2', '3', '4']} />);
  screen.getByRole('button').focus();
  rerender(<List2 on={false} jobs={['1', '4']} />);
  await frame();
  expect(document.activeElement).toBe(screen.getByText('4'));
});
