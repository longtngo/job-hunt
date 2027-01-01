import { Switch } from 'radix-ui';
import { useCareer, useCareerOn } from '@/api/hooks';
import { ResumeCleanup } from './ResumeCleanup';
import { guarded } from './SettingRow';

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

/** Labs: the features still being tried out. */
export function LabsSettings({ onResumes }: { onResumes?: () => void }) {
  return (
    <div className="w-full">
      <p className="mb-1 text-sm text-muted-foreground">Features still being tried out. They are off until you turn them on.</p>
      <CareerRow onResumes={onResumes} />
    </div>
  );
}
