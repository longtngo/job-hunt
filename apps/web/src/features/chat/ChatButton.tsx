import { MessageCircleCheckIcon, MessageCircleIcon, MessageCircleMoreIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { chatMark, useChats } from './live';

/** The chat icon on a row or a Board card: opens the chat beside that job. It says when there is a chat, an answer coming and one not yet
 * seen. Its presses stay off the row (which opens the job). */
export function ChatButton({ jobId, company, hasChat, onChat, className }: { jobId: number; company: string; hasChat: boolean; onChat: (jobId: number) => void; className?: string }) {
  const mark = useChats((all) => chatMark(all[jobId]));
  const Icon = mark === 'ready' ? MessageCircleCheckIcon : mark === 'wait' ? MessageCircleMoreIcon : MessageCircleIcon;
  const state = mark === 'failed' ? ', answer failed' : mark === 'ready' ? ', answer ready' : mark === 'wait' ? ', writing an answer' : hasChat ? ', has a chat' : '';
  return (
    <Button data-free="" type="button" variant="ghost" data-key="c" data-chat-mark={mark ?? undefined} className={cn(className, 'relative', (hasChat || mark) && 'text-primary [&_svg]:fill-accent')}
      aria-label={`Ask about ${company}${state}`} title={mark === 'failed' ? 'Answer failed' : mark === 'ready' ? 'Answer ready' : 'Ask'}
      onClick={(e) => { e.stopPropagation(); onChat(jobId); }}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}>
      <Icon />
      {(mark === 'ready' || mark === 'failed') && <span aria-hidden="true" className={cn('absolute top-1.5 right-1.5 size-2 rounded-full', mark === 'failed' ? 'bg-mid' : 'bg-primary')} />}
    </Button>
  );
}
