import { MessageCircleIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** The 💬 on a job card: opens that job's side chat; filled when the job already has one. Its presses stay off the card (which opens the detail sheet). */
export function ChatButton({ jobId, company, hasChat, onChat, icon, className }: { jobId: number; company: string; hasChat: boolean; onChat: (jobId: number) => void; /** An Inbox row's: the icon alone, tinted when the job has a chat. */ icon?: boolean; className?: string }) {
  const props = {
    type: 'button' as const, 'aria-label': `Side chat about ${company}`, title: hasChat ? 'Open the side chat' : 'Side chat about this job',
    onClick: (e: React.MouseEvent) => { e.stopPropagation(); onChat(jobId); },
    onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); },
  };
  if (icon) return <Button {...props} variant="ghost" className={cn(className, hasChat && 'text-primary [&_svg]:fill-accent')}><MessageCircleIcon /></Button>;
  return (
    <button {...props} className={cn('ml-auto shrink-0 cursor-pointer rounded-md border px-1.5 text-xs leading-5 hover:border-primary/45 max-sm:min-h-10', hasChat ? 'border-primary bg-primary text-primary-foreground' : 'bg-card')}>
      💬
    </button>
  );
}
