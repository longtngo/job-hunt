import { render, screen } from '@testing-library/react';
import type { RunStep } from '@jh/shared';
import { StepList } from './StepList';

const AT = '2026-11-28T10:47:00.000Z';
const steps: RunStep[] = [{ at: AT, kind: 'now', text: 'Opening the post' }, { at: AT, kind: 'ok', text: 'Opened' }, { at: AT, kind: 'now', text: 'Typing the phone number' }];

describe('StepList', () => {
  it('only the last step reads "now", and only while the run is live', () => {
    const { rerender } = render(<StepList steps={steps} startedAt={AT} live />);
    expect(screen.getAllByText('now')).toHaveLength(1);
    expect(screen.getByText('Typing the phone number').closest('li')?.textContent).toContain('now');
    rerender(<StepList steps={steps} startedAt={AT} live={false} />);
    expect(screen.queryByText('now')).toBeNull();
  });
});
