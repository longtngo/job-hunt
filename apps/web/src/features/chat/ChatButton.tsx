import { MessageCircleIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** The chat icon on a row or a Board card: opens that job's side chat; tinted when the job already has one. Its presses stay off the row (which opens the job). */
export function ChatButton({ jobId, company, hasChat, onChat, className }: { jobId: number; company: string; hasChat: boolean; onChat: (jobId: number) => void; className?: string }) {
  return (
    <Button type="button" variant="ghost" data-key="c" className={cn(className, hasChat && 'text-primary [&_svg]:fill-accent')}
      aria-label={`Side chat about ${company}`} title={hasChat ? 'Open the side chat' : 'Side chat about this job'}
      onClick={(e) => { e.stopPropagation(); onChat(jobId); }}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}>
      <MessageCircleIcon />
    </Button>
  );
}
