import { fireEvent, render, screen } from '@testing-library/react';
import { job, renderWithClient } from '../../test/fixtures';
import { JobCard } from '../board/JobCard';
import { ChatButton } from './ChatButton';

const press = (b: HTMLElement) => fireEvent.click(b);

describe('ChatButton', () => {
  it('on a card, a click opens the chat and not the card', () => {
    const onOpen = vi.fn(), onChat = vi.fn();
    renderWithClient(<JobCard job={job(4, { company: 'Acme' })} today="2026-12-23" onOpen={onOpen} onChat={onChat} />);
    press(screen.getByRole('button', { name: 'Side chat about Acme' }));
    expect(onChat).toHaveBeenCalledWith(4);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('article')); // the card itself still opens
    expect(onOpen).toHaveBeenCalledWith(4);
  });

  it('Enter and Space on the button stay off the card handler; other keys pass', () => {
    const up = vi.fn();
    render(<div onKeyDown={up}><ChatButton jobId={1} company="Acme" hasChat={false} onChat={vi.fn()} /></div>);
    const b = screen.getByRole('button');
    fireEvent.keyDown(b, { key: 'Enter' });
    fireEvent.keyDown(b, { key: ' ' });
    expect(up).not.toHaveBeenCalled();
    fireEvent.keyDown(b, { key: 'Tab' });
    expect(up).toHaveBeenCalledTimes(1);
  });

  it('says what it does, and is tinted only when the job has a chat', () => {
    const { rerender } = render(<ChatButton jobId={1} company="Acme" hasChat={false} onChat={vi.fn()} />);
    expect(screen.getByTitle('Side chat about this job').className).not.toContain('fill-accent');
    rerender(<ChatButton jobId={1} company="Acme" hasChat onChat={vi.fn()} />);
    expect(screen.getByTitle('Open the side chat').className).toContain('fill-accent');
  });
});
