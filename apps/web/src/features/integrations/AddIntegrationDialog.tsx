import { useEffect, useRef, useState } from 'react';
import { toast } from '@/lib/messages';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useAddGreenhouse, useApplyEnabled, useAddLinkedin, useLinkedinTask, useLostSave } from '@/api/hooks';
import { Act, CONTROL, toTitle } from '@/features/profile/SettingRow';
import { LiveLogin } from './LiveLogin';

type Step = 1 | 2 | { name?: string };
type Site = 'linkedin' | 'greenhouse';
const SERVICES = [
  { site: 'linkedin', name: 'LinkedIn', blurb: 'Reads LinkedIn job links, interviewer pages and your own profile as you.' },
  { site: 'greenhouse', name: 'Greenhouse', blurb: 'Log in to Greenhouse so it fills in your details and resume on its forms.' },
] as const;
// The whole screen on a phone.
const PHONE = 'max-[839px]:top-0 max-[839px]:left-0 max-[839px]:h-dvh max-[839px]:max-h-none max-[839px]:max-w-full max-[839px]:translate-x-0 max-[839px]:translate-y-0 max-[839px]:content-start max-[839px]:rounded-none [@media(height<480px)]:top-0 [@media(height<480px)]:left-0 [@media(height<480px)]:h-dvh [@media(height<480px)]:max-h-none [@media(height<480px)]:max-w-full [@media(height<480px)]:translate-x-0 [@media(height<480px)]:translate-y-0 [@media(height<480px)]:content-start [@media(height<480px)]:rounded-none';
const CLOSE_X = '[&_[data-slot=dialog-close]]:max-[839px]:size-11';

/** The Add account wizard: 1 choose a service, 2 log in through the live view, then the optional profile read. */
export function AddIntegrationDialog({ start, site: first, linkedinAdded, greenhouseAdded = false, onClose }: { start: 1 | 2; site?: Site; linkedinAdded: boolean; greenhouseAdded?: boolean; onClose: () => void }) {
  const [step, setStep] = useState<Step>(start);
  const [site, setSite] = useState<Site>(first ?? (start === 1 && linkedinAdded ? 'greenhouse' : 'linkedin'));
  const added = { linkedin: linkedinAdded, greenhouse: greenhouseAdded };
  const name = SERVICES.find((x) => x.site === site)?.name;
  const addGh = useAddGreenhouse();
  const applyOn = useApplyEnabled(); // off: the Greenhouse blurb does not say it fills forms
  const add = useAddLinkedin();
  const read = useLinkedinTask('profile');
  // The errors show in the dialog, or as a toast once it is gone; a late success closes only the dialog that is still open (not one
  // the user reopened since).
  const track = useLostSave();
  const err = add.error ?? read.error ?? addGh.error;
  // A login ends through Cancel, X, Back or Skip. Left another way (the browser's Back takes the page), it says so.
  const chosen = useRef(false);
  const close = () => { chosen.current = true; onClose(); };
  const at = useRef({ step, name });
  at.current = { step, name };
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    clearTimeout(later.current);
    // A tick later: StrictMode's dev remount cancels it.
    return () => { later.current = setTimeout(() => { if (!chosen.current && at.current.step === 2) toast(`The ${at.current.name} login was closed, because you left the page.`, { id: 'login-left' }); }); };
  }, []);
  const next = (x: Site) => {
    if (added[x] || addGh.isPending) return;
    setSite(x);
    if (x === 'linkedin') return setStep(2);
    // Greenhouse's view needs it added first: the choice adds it, then the login.
    const s = track('greenhouse-add', "Couldn't add Greenhouse.");
    addGh.mutateAsync().then(() => s.alive() && setStep(2), s.failed);
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent
        className={`${step === 2 ? `sm:max-w-[560px] ${PHONE}` : 'sm:max-w-md'} ${CLOSE_X}`}
        // The live login ends only through Cancel or the X: Escape goes to the LinkedIn page, and a click outside does nothing.
        // The first service that can be chosen takes focus, not an added one.
        onOpenAutoFocus={(e) => { const b = (e.currentTarget as HTMLElement).querySelector<HTMLElement>('[data-service]:not([aria-disabled])'); if (b) { e.preventDefault(); b.focus(); } }}
        data-keeps-open={step === 2 || undefined}
        onEscapeKeyDown={(e) => { if (step === 2) e.preventDefault(); }}
        onInteractOutside={(e) => { if (step === 2) e.preventDefault(); }}
        // What opened it may be gone (the empty page's Add account): then the page's title.
        onCloseAutoFocus={() => { setTimeout(() => toTitle()); }}
      >
        {step === 1 ? (
          <>
            <DialogHeader>
              <DialogTitle>Add an account</DialogTitle>
              <DialogDescription>Step 1 of 2. Which one?</DialogDescription>
            </DialogHeader>
            <div className="grid gap-2">
              {SERVICES.map((x) => (
                <button key={x.site} type="button" data-service={x.site} aria-disabled={added[x.site] || addGh.isPending || undefined} onClick={() => next(x.site)}
                  className="grid min-h-11 gap-0.5 rounded-lg border border-input px-4 py-3 text-left text-sm hover:bg-muted aria-disabled:border-border aria-disabled:opacity-60">
                  <b>{x.name}</b>
                  <span className="text-muted-foreground">{added[x.site] ? 'Already added.' : x.site === 'greenhouse' && !applyOn ? "Log in to Greenhouse in the app's own browser." : x.blurb}</span>
                </button>
              ))}
            </div>
            {err && <p role="alert" className="text-sm text-destructive">{err.message}</p>}
            <DialogFooter><Button variant="outline" className={CONTROL} onClick={close}>Cancel</Button></DialogFooter>
          </>
        ) : step === 2 ? (
          <>
            <DialogHeader>
              <DialogTitle>Log in to {name}</DialogTitle>
              <DialogDescription>{start === 1 && 'Step 2 of 2. '}This is the app's own browser, live. Type and press as usual. Your login stays in that browser, not on this device.</DialogDescription>
            </DialogHeader>
            <div className="min-w-0"><LiveLogin site={site} onLoggedIn={(who) => (site === 'linkedin' ? setStep({ name: who }) : close())} /></div>
            <p className="text-sm text-muted-foreground">{site === 'linkedin' ? 'When LinkedIn shows your feed, this closes by itself.' : 'When you are logged in to Greenhouse, this closes by itself.'}</p>
            {err && <p role="alert" className="text-sm text-destructive">{err.message}</p>}
            {site === 'linkedin' && <div><Act variant="link" className="h-auto min-h-9 px-0 text-left whitespace-normal underline max-[839px]:min-h-11" busy={add.isPending} onClick={() => { const s = track('linkedin-add', "Couldn't add LinkedIn."); add.mutateAsync().then(() => s.alive() && close(), s.failed); }}>Skip, and add my profile as a PDF or text</Act></div>}
            <DialogFooter className="flex-row justify-end">
              {/* Opened from an added account (Log in), step 1 has nothing to choose: no Back. */}
              {!added[site] && <Button variant="outline" className={CONTROL} onClick={() => setStep(1)}>Back</Button>}
              <Button variant="outline" className={CONTROL} onClick={close}>Cancel</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>LinkedIn is connected</DialogTitle>
              {step.name && <p className="text-sm">Logged in as {step.name}.</p>}
              <DialogDescription>Read your profile now, so that scoring knows more than your resume says? You can do it later from this page.</DialogDescription>
            </DialogHeader>
            {err && <p role="alert" className="text-sm text-destructive">{err.message}</p>}
            <DialogFooter>
              <Button variant="outline" className={CONTROL} onClick={close}>Not now</Button>
              <Act variant="default" busy={read.isPending} onClick={() => { const s = track('linkedin-read', "Couldn't start reading your LinkedIn profile."); read.mutateAsync().then(() => s.alive() && close(), s.failed); }}>Read my profile</Act>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
