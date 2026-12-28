import { Check, Copy } from 'lucide-react';
import { plain } from '@/features/shared/markdown-parse';
import { formatMessageTime } from '@/lib/format';
import { useCopy } from '@/lib/use-copy';
import { cn } from '@/lib/utils';
import { useChatMeta } from './chatMeta';

/** Time and copy under a message: yours reads time then copy, the answer's copy then time. Hidden until hover or focus unless the setting says always (or the pointer is a finger). */
export function MessageMeta({ at, text, side }: { at: string; text: string; side: 'user' | 'assistant' }) {
  const always = useChatMeta() === 'always';
  const { state, copy } = useCopy();
  const Icon = state === 'copied' ? Check : Copy;
  const button = (
    <button key="copy" type="button" aria-label="Copy message" title="Copy message" onClick={() => void copy(plain(text, { drafts: side === 'assistant' }))} className="grid size-5 place-items-center rounded hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary">
      <Icon className="size-3" />
    </button>
  );
  const time = <time key="time" dateTime={at} title={new Date(at).toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short' })}>{formatMessageTime(at)}</time>;
  // On the far side of the time, so that nothing to press moves when it shows.
  const said = <span key="said" role="status" className={state === 'failed' ? 'text-mid' : 'sr-only'}>{state === 'copied' ? 'Copied' : state === 'failed' ? "Couldn't copy" : ''}</span>;
  return (
    <div data-side={side} className={cn('relative flex items-center gap-1.5 text-xs text-muted-foreground transition-opacity', side === 'user' ? 'justify-end' : 'justify-start', !always && state !== 'failed' && 'opacity-0 group-hover/msg:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100')}>
      {side === 'user' ? [said, time, button] : [button, time, said]}
    </div>
  );
}
