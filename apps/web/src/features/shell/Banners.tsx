import { copy, type ErrorKind } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { useInstallBrowser, useResumeAi, type BrowserState } from '@/api/hooks';
import { Bar, Check, NOTE_TONE, SignInBody, useSignIn } from '@/features/firstrun/FirstRun';
import { afterGone, focusFallback, focusLost, watchMoved } from '@/lib/return-focus';

const TONE = { ...NOTE_TONE, good: 'bg-hi-soft' };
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

// Desktop app only, after setup. The text takes the line; a button sits beside it.
const Text = ({ children }: { children: React.ReactNode }) => <span className="min-w-0 flex-[1_1_16rem]">{children}</span>;

export function SignedOutBanner() {
  const s = useSignIn();
  return (
    <Banner>
      <Text>job-hunt is paused: sign in to Claude to carry on.</Text>
      <div className={s.phase === 'idle' ? '' : 'basis-full'}><SignInBody s={s} label="Sign in" size="sm" /></div>
    </Banner>
  );
}

export function BrowserBanner({ b }: { b: BrowserState }) {
  const install = useInstallBrowser();
  if (b.installing) return (
    <Banner tone="neutral">
      <span>Downloading the browser: {b.percent == null ? 'starting' : `${b.percent}%`} - about 200 MB</span>
      <span className="min-w-36 max-w-60 flex-1"><Bar percent={b.percent} /></span>
    </Banner>
  );
  // 'disk' and 'install' are fixed by trying again; 'config' (no folder to put it in) is not.
  const ERROR: Record<string, string> = { disk: "job-hunt's browser needs about 900 MB free to download again.", install: 'The browser download stopped. Check your internet connection, then try again.', config: 'job-hunt cannot set up its browser. Quit job-hunt and open it again.' };
  const text = (b.error && ERROR[b.error]) || "job-hunt's browser needs downloading again (about 200 MB).";
  return (
    <Banner>
      <Text>{text}</Text>
      {b.error !== 'config' && <Button size="sm" onClick={() => void install()}>{b.error ? 'Try again' : 'Download'}</Button>}
    </Banner>
  );
}

export const SetupDoneBanner = () => <Banner tone="good"><span className="flex items-center gap-1.5 font-medium text-hi"><Check /> You're all set. Add job links to get started.</span></Banner>;
