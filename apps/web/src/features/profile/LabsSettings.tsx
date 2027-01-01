import { useEffect, useRef, useState } from 'react';
import { Switch } from 'radix-ui';
import type { ApplyStop } from '@jh/shared';
import { ApiError } from '@/api/client';
import { useApply, useCareer, useCareerOn, useProfile, useSetApplyEnabled } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { ResumeCleanup } from './ResumeCleanup';
import { guarded } from './SettingRow';

/** What to tell the user about the live run after Stop: nothing when it closed, was stopped or was submitted (the job already shows as Applied); a confirm may have sent; any other state is still closing. */
const endNotice = (end: string | null, at: string) => {
  if (end === null || end === 'closed' || end === 'stopped' || end === 'submitted') return null;
  return end === 'confirm' ? `Turned off. The form at ${at} may have been sent: answer Did it go through? in Applying.` : `Turned off. The form at ${at} is still closing.`;
};

/** How the sentence about Apply for me ends, by the "Stop so you can check" choice. */
const STOPS: Record<ApplyStop, string> = {
  always: ', and stops for you to review before submitting.',
  unsure: ', and stops for you to review when it is unsure, you answered something, or the employer is new to you.',
  never: ', and can submit without your review. It still stops on the first application to an employer and for questions it cannot answer.',
};

const LabSwitch = ({ id, labelledBy, checked, busy, onChange }: { id: string; labelledBy: string; checked: boolean; busy: boolean; onChange: (v: boolean) => void }) => (
  <Switch.Root aria-labelledby={labelledBy} checked={checked} aria-disabled={busy || undefined} onCheckedChange={(v) => { if (!busy) onChange(v); }}
    id={id} className="relative inline-flex h-6 w-11 items-center rounded-full border border-muted-foreground bg-card p-px transition-colors data-[state=checked]:border-primary data-[state=checked]:bg-primary aria-disabled:opacity-50 max-sm:h-8 max-sm:w-14 max-[840px]:before:absolute max-[840px]:before:inset-x-0 max-[840px]:before:-inset-y-[11px] [@media(height<480px)]:before:absolute [@media(height<480px)]:before:inset-x-0 [@media(height<480px)]:before:-inset-y-[11px]">
    <Switch.Thumb className="block size-5 rounded-full bg-muted-foreground transition-transform data-[state=checked]:bg-white data-[state=checked]:translate-x-5 max-sm:size-7 max-sm:data-[state=checked]:translate-x-6" />
  </Switch.Root>
);

/** Optimized resumes: saved on change. Turning it off stops the AI reading, so it has no Undo. */
function CareerRow({ onResumes }: { onResumes?: () => void }) {
  const career = useCareer().data;
  const set = useCareerOn();
  if (!career) return null;
  const shown = set.isPending ? !!set.variables : career.on;
  const change = (on: boolean) => {
    const said = guarded('labs-career', !on);
    set.mutate(on, { onSuccess: () => said(`Optimized resumes ${on ? 'on' : 'off'}`, () => set.mutateAsync(!on)) });
  };
  return (
    <>
    <div className="grid gap-2 border-b py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="labs-career" className="flex items-center gap-2 text-base font-semibold">Optimized resumes <span className="rounded-full border px-2 py-0.5 text-xs font-normal text-muted-foreground">Beta</span></h3>
        <label className="flex items-center gap-2 text-sm">
          {set.isPending && <span aria-hidden="true" className="inline-block size-[13px] animate-spin rounded-full border-2 border-current border-t-transparent" />}
          {shown ? 'On' : 'Off'}
          <LabSwitch id="labs-career-switch" labelledBy="labs-career" checked={shown} busy={set.isPending} onChange={change} />
        </label>
        <span role="status" className="sr-only">{set.isPending && 'Saving'}</span>
      </div>
      <p className="text-sm">Reads your resume and LinkedIn into one career record and prints your resume from it. Makes a resume for one job, from your facts.</p>
      <p className="text-xs text-muted-foreground">Off hides it everywhere: applications get the file you uploaded. Resumes you made are kept.</p>
      {set.isError && <p role="alert" className="text-sm text-destructive">Could not save: {set.error.message.replace(/\.$/, '')}.</p>}
    </div>
    {career.on && shown && <ResumeCleanup onResumes={onResumes} />}
    </>
  );
}

/** Labs: the "Apply for me (Beta)" switch. Saves on change; turning it off with runs open asks first. */
export function LabsSettings({ onResumes }: { onResumes?: () => void }) {
  const apply = useApply();
  const stopAt = useProfile().data?.applyStop; // not known yet: no stop is promised
  const set = useSetApplyEnabled();
  const [ask, setAsk] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // The turned-off notice waits in `due` until the modal has closed: text written into the card while the modal hides it (aria-hidden) is never announced.
  const due = useRef<string | null>(null); // a ref: the close handler may be the one from the last render before the dialog unmounted
  // Whether the dialog is on screen (hiding the card), from its own open and close edges: `ask` goes false when the close starts, but the card stays hidden until the exit ends.
  const open = useRef(false);
  const [onScreen, setOnScreen] = useState(false); // the same edges as `open`, for rendering: the error waits for the close like the notice
  const edge = (v: boolean) => { open.current = v; setOnScreen(v); };
  const d = apply.data;
  // What the dialog names and what Stop posts are one snapshot: the ids come from the very list the user read.
  const runs = d ? [...(d.now ? [d.now] : []), ...d.queue] : [];
  const ids = runs.map((r) => r.id);
  const liveAt = d?.now?.company ?? 'an unnamed company';
  const left = [d?.queue.length ? `${d.queue.length} queued` : '', d?.now ? `1 ${d.now.state === 'stopped' ? 'form open' : 'filling a form'} at ${liveAt}` : ''].filter(Boolean).join(', ');
  // The runs ended on their own while the dialog was open: nothing is left to stop, so it goes away (the switch stays on).
  useEffect(() => { if (!ids.length) setAsk(false); }, [ids.length]);

  if (apply.isError && !d) return <div className="p-4 text-sm">Could not load your settings.</div>;
  if (!d) return <div className="p-4"><Skeleton className="h-40 w-full" /></div>;

  const shown = set.isPending ? !!set.variables?.enabled : d.enabled;
  // Any failure re-reads the server's answer (the off may be saved though the reply was lost). A 409 means a run came or went since the list was read: if any run is open, show the dialog with the fresh list so the user decides again. True when it was that refusal.
  const reread = (e: Error) => {
    const clash = e instanceof ApiError && e.status === 409;
    void apply.refetch().then((r) => { if (clash && (r.data?.now || r.data?.queue.length)) setAsk(true); });
    return clash;
  };
  // Only a 400 or 409 changed nothing; any other failure may have saved.
  const undone = set.error instanceof ApiError && (set.error.status === 400 || set.error.status === 409);
  const toggle = (enabled: boolean) => {
    if (!enabled && ids.length) return setAsk(true);
    setNotice(null);
    const said = guarded('labs-switch', !enabled);
    set.mutate({ enabled }, { onError: reread, onSuccess: () => offerUndo(said, enabled) });
  };
  // Turning it back off while a run has started meanwhile is refused (409), and `reread` then asks.
  // Turned off, it stops more and has no Undo.
  const offerUndo = (said: ReturnType<typeof guarded>, enabled: boolean) => said(`Apply for me ${enabled ? 'on' : 'off'}`, () => set.mutateAsync({ enabled: !enabled }).catch((e: Error) => { reread(e); throw e; }));
  const stop = () => {
    const said = guarded('labs-switch', true);
    set.mutate({ enabled: false, stopRuns: ids }, {
      onSuccess: (r) => { offerUndo(said, false); setAsk(false); const text = endNotice(r.liveEnd, liveAt); if (open.current) due.current = text; else setNotice(text); },
      // Anything but that refusal shows on the card.
      onError: (e) => { if (!reread(e)) setAsk(false); },
    });
  };

  return (
    <div className="w-full">
      <p className="mb-1 text-sm text-muted-foreground">Features still being tried out. They are off until you turn them on.</p>
      <div className="grid gap-2 border-b py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="labs-apply" className="flex items-center gap-2 text-base font-semibold">Apply for me <span className="rounded-full border px-2 py-0.5 text-xs font-normal text-muted-foreground">Beta</span></h3>
          <label className="flex items-center gap-2 text-sm">
            {set.isPending && <span aria-hidden="true" className="inline-block size-[13px] animate-spin rounded-full border-2 border-current border-t-transparent" />}
            {shown ? 'On' : 'Off'}
            <LabSwitch id="labs-switch" labelledBy="labs-apply" checked={shown} busy={set.isPending} onChange={toggle} />
          </label>
          <span role="status" className="sr-only">{set.isPending && 'Saving'}</span>
        </div>
        <p className="text-sm">The app opens the job's application page in a browser it controls, fills the form from your profile and saved answers{(stopAt && STOPS[stopAt]) ?? '.'}</p>
        <p className="text-xs text-muted-foreground">Turning it off hides Apply for me everywhere. Your saved answers and past runs are kept.</p>
        {d.enabled && left && <p className="text-sm">Right now: {left}.</p>}
        <div role="status" className="empty:absolute">{notice && <p className="rounded-lg bg-lo-soft px-3.5 py-2.5 text-sm text-lo">{notice}</p>}</div>
        {set.isError && !ask && !onScreen && (
          <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            Could not save: {set.error.message.replace(/\.$/, '')}. {undone ? 'Your choice was undone.' : 'Your choice may or may not have been saved.'}
            <Button size="sm" variant="outline" onClick={() => toggle(set.variables?.enabled === true)}>Retry</Button>
          </p>
        )}
      </div>
      <CareerRow onResumes={onResumes} />
      <Dialog open={ask} onOpenChange={(o) => { if (o || set.isPending) return; set.reset(); setAsk(false); }}>
        <DialogContent onOpenAutoFocus={() => edge(true)} onCloseAutoFocus={() => { edge(false); setNotice(due.current); due.current = null; }}>
          <DialogHeader>
            <DialogTitle>Turn off Apply for me?</DialogTitle>
            <DialogDescription>{left} will stop. {d.queue.length ? `Queued runs are removed${d.now ? `; the form at ${liveAt} closes without submitting` : ''}` : `The form at ${liveAt} closes without submitting`}. Your saved answers and past runs are kept.</DialogDescription>
          </DialogHeader>
          <span role="status" className="sr-only">{set.isPending && 'Saving'}</span>
          <DialogFooter>
            <Button variant="outline" disabled={set.isPending} onClick={() => { set.reset(); setAsk(false); }}>Cancel</Button>
            <Button variant="destructive" disabled={set.isPending} onClick={stop}>Stop them and turn off</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
