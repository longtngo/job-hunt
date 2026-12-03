import { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { formatMessageTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useChatMeta } from './chatMeta';

/** Time and copy under a message: yours reads time then copy, the answer's copy then time. Hidden until hover or focus unless the setting says always (or the pointer is a finger). */
export function MessageMeta({ at, text, side }: { at: string; text: string; side: 'user' | 'assistant' }) {
  const [copied, setCopied] = useState(false);
  const always = useChatMeta() === 'always';
  const copy = async () => { try { await navigator.clipboard.writeText(text); setCopied(true); } catch { /* clipboard refused: stays a copy icon */ } };
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  const Icon = copied ? Check : Copy;
  const button = (
    <button key="copy" type="button" aria-label="Copy message" title="Copy message" onClick={copy} className="grid size-5 place-items-center rounded hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary">
      <Icon className="size-3" />
    </button>
  );
  const time = <time key="time" dateTime={at} title={new Date(at).toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short' })}>{formatMessageTime(at)}</time>;
  return (
    <div data-side={side} className={cn('flex items-center gap-1.5 text-xs text-muted-foreground transition-opacity', side === 'user' ? 'justify-end' : 'justify-start', !always && 'opacity-0 group-hover/msg:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100')}>
      {side === 'user' ? [time, button] : [button, time]}
    </div>
  );
}
