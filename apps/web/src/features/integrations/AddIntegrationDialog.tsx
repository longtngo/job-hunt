import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useAddGreenhouse, useApplyEnabled, useAddLinkedin, useLinkedinTask, useLostSave } from '@/api/hooks';
import { LiveLogin } from './LiveLogin';

type Step = 1 | 2 | { name?: string };
type Site = 'linkedin' | 'greenhouse';
const SERVICES = [
  { site: 'linkedin', name: 'LinkedIn', blurb: 'Read LinkedIn job links, interviewer pages and your own profile.', mark: 'in', color: 'bg-[#0a66c2]' },
  { site: 'greenhouse', name: 'Greenhouse', blurb: 'Log in to Greenhouse so it fills in your details and resume on its forms.', mark: 'G', color: 'bg-[#24a47f]' },
] as const;

/** The Add integration wizard: 1 choose a service, 2 log in through the live view, then the optional profile read. */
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
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent
        className={step === 2 ? 'sm:max-w-3xl' : 'sm:max-w-lg'}
        // The live login ends only through Cancel or the X: Escape goes to the LinkedIn page, and a click outside does nothing.
        // Radix would focus the first control, which can be a refused radio: the chosen service takes it instead.
        onOpenAutoFocus={(e) => { const r = (e.currentTarget as HTMLElement).querySelector<HTMLElement>('input[type="radio"]:checked:not([aria-disabled])'); if (r) { e.preventDefault(); r.focus(); } }}
        onEscapeKeyDown={(e) => { if (step === 2) e.preventDefault(); }}
        onInteractOutside={(e) => { if (step === 2) e.preventDefault(); }}
      >
        {step === 1 ? (
          <>
            <DialogHeader>
              <DialogTitle>Add integration</DialogTitle>
              <DialogDescription>Step 1 of 2: choose a service</DialogDescription>
            </DialogHeader>
            <fieldset className="grid gap-2">
              <legend className="sr-only">Service</legend>
              {SERVICES.map((x) => (
                <label key={x.site} className={`flex items-center gap-3 rounded-lg border p-3 has-[:checked]:border-primary has-[:checked]:ring-1 has-[:checked]:ring-primary has-[:focus-visible]:ring-2 ${added[x.site] ? 'opacity-60' : 'cursor-pointer'}`}>
                  {/* A native radio, checked for the chosen service; one already added cannot be chosen. */}
                  <input type="radio" name="service" value={x.site} className="sr-only" checked={site === x.site} aria-disabled={added[x.site] || undefined} onChange={() => { if (!added[x.site]) setSite(x.site); }} />
                  <div aria-hidden className={`grid size-9 flex-none place-items-center rounded-md text-sm font-bold text-white ${x.color}`}>{x.mark}</div>
                  <div className="text-sm">
                    <div className="font-semibold">{x.name}</div>
                    <div className="text-muted-foreground">{added[x.site] ? 'Already added.' : x.site === 'greenhouse' && !applyOn ? "Log in to Greenhouse in the app's own browser." : x.blurb}</div>
                  </div>
                </label>
              ))}
            </fieldset>
            {err && <p role="alert" className="text-sm text-destructive">{err.message}</p>}
            <DialogFooter>
              <Button variant="ghost" onClick={onClose}>Cancel</Button>
              {/* Greenhouse's view needs it added first: Next adds it, then the login. */}
              <Button disabled={added[site] || addGh.isPending} onClick={() => { if (site === 'linkedin') return setStep(2); const s = track('greenhouse-add', "Couldn't add Greenhouse."); addGh.mutateAsync().then(() => s.alive() && setStep(2), s.failed); }}>Next</Button>
            </DialogFooter>
          </>
        ) : step === 2 ? (
          <>
            <DialogHeader>
              <DialogTitle>Log in to {name}</DialogTitle>
              <DialogDescription>Step 2 of 2: log in inside the app's own browser</DialogDescription>
            </DialogHeader>
            <p className="text-sm text-muted-foreground">This is a live view of the browser the app uses on the server. Type and click as usual; your login stays in that browser, not on this device.</p>
            <LiveLogin site={site} onLoggedIn={(who) => (site === 'linkedin' ? setStep({ name: who }) : onClose())} />
            <p className="text-sm text-muted-foreground">{site === 'linkedin' ? 'When LinkedIn shows your feed, this closes by itself.' : 'When you are logged in to Greenhouse, this closes by itself.'}</p>
            {err && <p role="alert" className="text-sm text-destructive">{err.message}</p>}
            <div className="flex flex-wrap items-center justify-between gap-2">
              {site === 'linkedin' && <Button variant="ghost" disabled={add.isPending} onClick={() => { const s = track('linkedin-add', "Couldn't add LinkedIn."); add.mutateAsync().then(() => s.alive() && onClose(), s.failed); }}>Skip: add my profile as PDF or text</Button>}
              <div className="flex gap-2">
                {/* Opened from an added LinkedIn (Log in), step 1 has nothing to choose: no Back. */}
                {!added[site] && <Button variant="ghost" onClick={() => setStep(1)}>Back</Button>}
                <Button variant="ghost" onClick={onClose}>Cancel</Button>
              </div>
            </div>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>LinkedIn connected</DialogTitle>
              {step.name && <p className="text-sm text-muted-foreground">Logged in as {step.name}</p>}
              <DialogDescription>Read your LinkedIn profile now for fit scoring? Optional: your resume is enough. You can do it later from the LinkedIn integration.</DialogDescription>
            </DialogHeader>
            {err && <p role="alert" className="text-sm text-destructive">{err.message}</p>}
            <DialogFooter>
              <Button variant="ghost" onClick={onClose}>Not now</Button>
              <Button disabled={read.isPending} onClick={() => { const s = track('linkedin-read', "Couldn't start reading your LinkedIn profile."); read.mutateAsync().then(() => s.alive() && onClose(), s.failed); }}>Read my profile</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
