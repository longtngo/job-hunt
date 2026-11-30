import { cn } from '@/lib/utils';

/** The 💬 on a job card: opens that job's side chat; filled when the job already has one. Its presses stay off the card (which opens the detail sheet). */
export function ChatButton({ jobId, company, hasChat, onChat }: { jobId: number; company: string; hasChat: boolean; onChat: (jobId: number) => void }) {
  return (
    <button
      type="button"
      aria-label={`Side chat about ${company}`}
      title={hasChat ? 'Open the side chat' : 'Side chat about this job'}
      className={cn('ml-auto shrink-0 cursor-pointer rounded-md border px-1.5 text-xs leading-5 hover:border-primary/45 max-sm:min-h-10', hasChat ? 'border-primary bg-primary text-primary-foreground' : 'bg-card')}
      onClick={(e) => { e.stopPropagation(); onChat(jobId); }}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}
    >
      💬
    </button>
  );
}
