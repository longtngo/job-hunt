import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useAddLinkedin, useLinkedinTask, useLostSave } from '@/api/hooks';
import { LiveLogin } from './LiveLogin';

type Step = 1 | 2 | { name?: string };

/** The Add integration wizard: 1 choose a service, 2 log in through the live view, then the optional profile read. */
export function AddIntegrationDialog({ start, linkedinAdded, onClose }: { start: 1 | 2; linkedinAdded: boolean; onClose: () => void }) {
  const [step, setStep] = useState<Step>(start);
  const add = useAddLinkedin();
  const read = useLinkedinTask('profile');
  // The errors show in the dialog, or as a toast once it is gone; a late success closes only the dialog that is still open (not one
  // the user reopened since).
  const track = useLostSave();
  const err = add.error ?? read.error;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent
        className={step === 2 ? 'sm:max-w-3xl' : 'sm:max-w-lg'}
        // The live login ends only through Cancel or the X: Escape goes to the LinkedIn page, and a click outside does nothing.
        onEscapeKeyDown={(e) => { if (step === 2) e.preventDefault(); }}
        onInteractOutside={(e) => { if (step === 2) e.preventDefault(); }}
      >
        {step === 1 ? (
          <>
            <DialogHeader>
              <DialogTitle>Add integration</DialogTitle>
              <DialogDescription>Step 1 of 2: choose a service</DialogDescription>
            </DialogHeader>
            <fieldset>
              <legend className="sr-only">Service</legend>
              <label className={`flex items-center gap-3 rounded-lg border p-3 has-[:checked]:border-primary has-[:checked]:ring-1 has-[:checked]:ring-primary has-[:focus-visible]:ring-2 ${linkedinAdded ? 'opacity-60' : 'cursor-pointer'}`}>
                {/* The only service for now: a native radio, checked unless LinkedIn is already added. */}
                <input type="radio" name="service" value="linkedin" className="sr-only" defaultChecked={!linkedinAdded} disabled={linkedinAdded} />
                <div aria-hidden className="grid size-9 flex-none place-items-center rounded-md bg-[#0a66c2] text-sm font-bold text-white">in</div>
                <div className="text-sm">
                  <div className="font-semibold">LinkedIn</div>
                  <div className="text-muted-foreground">{linkedinAdded ? 'Already added.' : 'Read LinkedIn job links, interviewer pages and your own profile.'}</div>
                </div>
              </label>
            </fieldset>
            <DialogFooter>
              <Button variant="ghost" onClick={onClose}>Cancel</Button>
              <Button disabled={linkedinAdded} onClick={() => setStep(2)}>Next</Button>
            </DialogFooter>
          </>
        ) : step === 2 ? (
          <>
            <DialogHeader>
              <DialogTitle>Log in to LinkedIn</DialogTitle>
              <DialogDescription>Step 2 of 2: log in inside the app's own browser</DialogDescription>
            </DialogHeader>
            <p className="text-sm text-muted-foreground">This is a live view of the browser the app uses on the server. Type and click as usual; your login stays in that browser, not on this device.</p>
            <LiveLogin onLoggedIn={(name) => setStep({ name })} />
            <p className="text-sm text-muted-foreground">When LinkedIn shows your feed, this closes by itself.</p>
            {err && <p role="alert" className="text-sm text-destructive">{err.message}</p>}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button variant="ghost" disabled={add.isPending} onClick={() => { const s = track('linkedin-add', "Couldn't add LinkedIn."); add.mutateAsync().then(() => s.alive() && onClose(), s.failed); }}>Skip: add my profile as PDF or text</Button>
              <div className="flex gap-2">
                {/* Opened from an added LinkedIn (Log in), step 1 has nothing to choose: no Back. */}
                {!linkedinAdded && <Button variant="ghost" onClick={() => setStep(1)}>Back</Button>}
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
