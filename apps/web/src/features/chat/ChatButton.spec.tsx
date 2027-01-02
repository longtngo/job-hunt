import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { job, renderWithClient, testQueryClient } from '../../test/fixtures';
import { JobCard } from '../board/JobCard';
import { ChatButton } from './ChatButton';
import { putChat } from './live';

const press = (b: HTMLElement) => fireEvent.click(b);

describe('ChatButton', () => {
  it('on a card, a click opens the chat and not the card', () => {
    const onOpen = vi.fn(), onChat = vi.fn();
    renderWithClient(<JobCard job={job(4, { company: 'Acme' })} today="2026-12-23" onOpen={onOpen} onChat={onChat} />);
    press(screen.getByRole('button', { name: 'Ask about Acme' }));
    expect(onChat).toHaveBeenCalledWith(4);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('article')); // the card itself still opens
    expect(onOpen).toHaveBeenCalledWith(4);
  });

  it('Enter and Space on the button stay off the card handler; other keys pass', () => {
    const up = vi.fn();
    renderWithClient(<div onKeyDown={up}><ChatButton jobId={1} company="Acme" hasChat={false} onChat={vi.fn()} /></div>);
    const b = screen.getByRole('button');
    fireEvent.keyDown(b, { key: 'Enter' });
    fireEvent.keyDown(b, { key: ' ' });
    expect(up).not.toHaveBeenCalled();
    fireEvent.keyDown(b, { key: 'Tab' });
    expect(up).toHaveBeenCalledTimes(1);
  });

  it('says what it does, what there is and what it waits for, and is tinted only with something to show', async () => {
    const { container } = renderWithClient(<><ChatButton jobId={1} company="Acme" hasChat={false} onChat={vi.fn()} /><ChatButton jobId={2} company="Birch" hasChat onChat={vi.fn()} /></>);
    expect(screen.getByRole('button', { name: 'Ask about Acme' }).className).not.toContain('fill-accent');
    expect(screen.getByRole('button', { name: 'Ask about Birch, has a chat' }).className).toContain('fill-accent');
    expect(container.querySelector('[data-chat-mark]')).toBeNull();
  });
  it.each([
    ['an answer coming', { live: { from: '', q: 'q', text: '', calls: [], down: [], startedAt: 0, reading: true } }, 'Ask about Acme, writing an answer', 'Opens a chat beside it.'],
    ['an answer not yet seen', { ready: 'done' as const }, 'Ask about Acme, answer ready', 'An answer is ready.'],
    ['a failed answer not yet seen', { ready: 'failed' as const }, 'Ask about Acme, answer failed', 'The answer failed.'],
  ])('says %s', async (_, state, name, does) => {
    const qc = testQueryClient();
    putChat(qc, 1, () => state);
    render(<QueryClientProvider client={qc}><ChatButton jobId={1} company="Acme" hasChat onChat={vi.fn()} /></QueryClientProvider>);
    // An answer not yet seen is said in the tooltip too: its icon alone does not tell a ready one from a failed one.
    const b = await screen.findByRole('button', { name });
    expect(b.getAttribute('data-tip')).toBe('Ask about this job');
    expect(b.getAttribute('data-tip-does')).toBe(does);
    expect(b.hasAttribute('title')).toBe(false);
  });
});
