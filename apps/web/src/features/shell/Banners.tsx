import { copy, type ErrorKind } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { useResumeAi } from '@/api/hooks';

const TONE = { bad: 'bg-lo-soft', warn: 'bg-mid-soft', neutral: 'bg-muted' };
const Banner = ({ tone = 'warn', children }: { tone?: keyof typeof TONE; children: React.ReactNode }) => (
  <div role="status" className={`mx-4 mt-3 flex flex-wrap items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-sm ${TONE[tone]}`}>{children}</div>
);

export function AiPausedBanner({ paused }: { paused: { kind: ErrorKind; message: string } }) {
  const resume = useResumeAi();
  return (
    <Banner tone="bad">
      {copy.errorMessage(paused.kind, { message: paused.message })}
      <Button size="sm" onClick={() => resume.mutate(undefined)} disabled={resume.isPending}>Resume</Button>
    </Banner>
  );
}

export const LinkedinBanner = ({ onProfile }: { onProfile: () => void }) => (
  <Banner>
    {copy.banner.linkedinPaused}
    <Button size="sm" onClick={onProfile}>Go to Profile</Button>
  </Banner>
);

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
