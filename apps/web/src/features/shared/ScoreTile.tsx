import { copy } from '@jh/shared';
import { cn } from '@/lib/utils';

/** The score band of a shown (one-decimal) value: hi 7 and up, mid 4 to 6.9, lo under 4. */
export const tier = (s: number) => (s >= 7 ? 'hi' : s >= 4 ? 'mid' : 'lo');
const BAND = { hi: 'bg-hi-soft text-hi', mid: 'bg-mid-soft text-mid', lo: 'bg-lo-soft text-lo' } as const;
const band = (s: number) => BAND[tier(s)];

export interface ScoreTileProps { score: number | null; stale?: boolean; noProfile?: boolean; ingest?: boolean; error?: boolean; /** The score is all yours: labelled "yours", not "fit". */ yours?: boolean; /** Small text under the "-" of an unscored job. */ label?: string; className?: string }

// Precedence: error (an Initialized job's failed ingest), working, then score. No score (no profile yet) is the neutral "-".
export function ScoreTile({ score, stale, noProfile, ingest, error, yours, label, className }: ScoreTileProps) {
  const shown = score == null ? null : Number(score.toFixed(1)); // band from what is displayed: 6.96 reads 7.0 and is green
  const base = 'flex flex-col items-center justify-center font-bold';
  const tone = error ? 'bg-lo-soft text-lo' : ingest || shown == null ? 'bg-muted text-muted-foreground' : band(shown);
  return (
    <div data-testid="score" title={error ? "Couldn't read this post" : ingest ? undefined : noProfile ? 'No profile yet' : shown == null ? 'Not scored yet' : stale ? 'Scored against an older profile' : undefined} className={cn(base, tone, className)}>
      {error ? '!' : ingest ? <div aria-label="Working" className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : shown == null ? <>-{label && <small className="text-[10px] font-medium opacity-80">{label}</small>}</> : (
        <>{shown.toFixed(1)}<small className={cn('text-[10px]', yours ? 'font-bold' : 'font-medium opacity-80')}>{yours ? copy.yours.badge : 'fit'}</small></>
      )}
    </div>
  );
}
