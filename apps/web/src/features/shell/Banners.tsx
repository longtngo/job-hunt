import { copy, type ErrorKind } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { useResumeAi } from '@/api/hooks';
import { afterGone, focusFallback, focusLost, watchMoved } from '@/lib/return-focus';

const TONE = { bad: 'bg-lo-soft', warn: 'bg-mid-soft', neutral: 'bg-muted' };
const Banner = ({ tone = 'warn', children }: { tone?: keyof typeof TONE; children: React.ReactNode }) => (
  // On phones its button is a 40 px touch target.
  <div role="status" className={`mx-4 mt-3 flex flex-wrap items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-sm max-sm:[&_button]:min-h-10 ${TONE[tone]}`}>{children}</div>
);

export function AiPausedBanner({ paused }: { paused: { kind: ErrorKind; message: string } }) {
  const resume = useResumeAi();
  const press = () => {
    const moved = watchMoved();
    // The banner leaves once the status is refetched. Focus goes to the page's resting place; the Board at 1280 has none, so the tab.
    // mutateAsync: the banner may unmount before a per-call onSuccess would run. Errors toast from the MutationCache.
    resume.mutateAsync(undefined).then(() => afterGone(() => !document.querySelector('[data-resume]'), () => {
      focusFallback();
      if (focusLost(null)) document.querySelector<HTMLElement>('[role="tab"][data-state="active"]')?.focus();
    }, moved), () => undefined);
  };
  return (
    <Banner tone="bad">
      {copy.errorMessage(paused.kind, { message: paused.message })}
      <Button size="sm" data-resume onClick={press} disabled={resume.isPending}>Resume</Button>
    </Banner>
  );
}

export const NoProfileBanner = ({ onProfile }: { onProfile: () => void }) => (
  <Banner>
    {copy.fitNeedsProfile}
    <Button size="sm" onClick={onProfile}>Set up profile</Button>
  </Banner>
);

export const NoMatchBanner = ({ filter, onClear }: { filter: string; onClear: () => void }) => (
  <Banner tone="neutral">
    No jobs match "{filter}".
    <Button size="sm" variant="outline" onClick={onClear}>Clear filter</Button>
  </Banner>
);
