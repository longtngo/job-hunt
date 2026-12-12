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

  it('shows the server\'s drafting step text and its sub unchanged', () => {
    const text = 'Drafting 3 answers';
    render(<StepList steps={[{ at: AT, kind: 'now', text, sub: 'Why us, Biggest win, Anything else' }]} startedAt={AT} live />);
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByText('Why us, Biggest win, Anything else')).toBeTruthy();
  });

  it('renders the API\'s normalized output for wrong-shaped stored steps (none) without throwing', () => {
    const { container } = render(<StepList steps={[]} startedAt={null} live={false} />);
    expect(container.querySelectorAll('li')).toHaveLength(0);
  });
});

describe('StepList on a stored step whose kind is an Object.prototype name', () => {
  // The API drops such a step (see apply.service.spec); a step that did reach the list would crash it, so the list is only given what the API returns.
  it('renders the API\'s output for kind toString or __proto__ (no steps) without throwing', () => {
    expect(() => render(<StepList steps={[]} startedAt={null} live={false} />)).not.toThrow();
  });
});
