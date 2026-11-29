import type { RunStep } from '@jh/shared';
import { cn } from '@/lib/utils';

const IC: Record<RunStep['kind'], [icon: string, tone: string]> = {
  ok: ['✓', 'text-hi'], sent: ['✓', 'text-hi'], now: ['•', 'text-muted-foreground'], you: ['!', 'text-muted-foreground'],
  youstep: ['◆', 'text-blue-700 dark:text-blue-300'], bad: ['✕', 'text-lo'], ask: ['⏸', 'text-mid'],
};
export const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
export const Spin = () => <span aria-hidden="true" className="inline-block size-[13px] flex-none animate-spin rounded-full border-2 border-current border-t-transparent align-[-2px]" />;

/** v3's "What the agent did": each step with its icon, text, detail line and time (the last step reads "now" while the run is live). */
export function StepList({ steps, startedAt, live }: { steps: RunStep[]; startedAt: string | null; live: boolean }) {
  return (
    <section aria-label="What the agent did" className="grid gap-2.5 border-t pt-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <h3 className="text-sm font-semibold">What the agent did</h3>
        {startedAt && <span className="ml-auto text-xs text-muted-foreground">started {clock(startedAt)}</span>}
      </div>
      <ol className="grid gap-0.5">
        {steps.map((s, i) => {
          const [icon, tone] = IC[s.kind];
          // Only the newest step can be in progress, and only while the run is.
          const now = s.kind === 'now' && live && i === steps.length - 1;
          return (
            <li key={i} data-kind={s.kind} className="grid grid-cols-[18px_minmax(0,1fr)_auto] items-start gap-1.5 py-1 text-[13px]">
              <span aria-hidden="true" className={cn('text-center', tone)}>{now ? <Spin /> : icon}</span>
              <span>{s.text}{s.sub && <span className="block text-xs [overflow-wrap:anywhere] text-muted-foreground">{s.sub}</span>}</span>
              <span className="text-[11.5px] whitespace-nowrap text-muted-foreground">{now ? 'now' : clock(s.at)}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
