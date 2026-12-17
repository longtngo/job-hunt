import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { job } from '../../test/fixtures';
import { OutcomeDialog } from './OutcomeDialog';

afterEach(cleanup);

describe('OutcomeDialog', () => {
  it('fixed on a started job: no radios, titled Abandon, sends Abandoned whatever the preset', () => {
    const onConfirm = vi.fn();
    render(<OutcomeDialog job={job(1, { status: 'applied', company: 'Acme' })} preset="Rejected" fixed onConfirm={onConfirm} onCancel={() => undefined} />);
    expect(screen.queryAllByRole('radio')).toEqual([]);
    expect(screen.getByRole('heading', { name: /^Abandon .*\?$/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: ' why ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Abandon' }));
    expect(onConfirm).toHaveBeenCalledWith('Abandoned', 'why');
  });


  it('without fixed, a started job offers the outcomes and sends the one chosen', () => {
    const onConfirm = vi.fn();
    render(<OutcomeDialog job={job(1, { status: 'applied', company: 'Acme' })} preset="Rejected" onConfirm={onConfirm} onCancel={() => undefined} />);
    expect(screen.getAllByRole('radio').length).toBeGreaterThan(1);
    expect(screen.getByRole('heading', { name: /^How did .* end\?$/ })).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Accepted'));
    fireEvent.click(screen.getByRole('button', { name: 'Move to Done' }));
    expect(onConfirm).toHaveBeenCalledWith('Accepted', '');
  });
});
