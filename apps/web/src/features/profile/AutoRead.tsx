import { useState } from 'react';
import { usePutSkills, useLostSave, useSkills } from '@/api/hooks';
import { saidWithUndo } from '@/features/detail/skills/actions';
import { unsay } from '@/lib/messages';

const WORDS = { autoResume: 'Read my skills again when I replace it', autoLinkedin: 'Read my skills again when this changes' };

/** Whether a changed text is read again: saved at once, with its Undo. */
export function AutoRead({ field }: { field: keyof typeof WORDS }) {
  const { data } = useSkills();
  const put = usePutSkills();
  const track = useLostSave();
  // What was just pressed, until its save settles: a second press goes the way the box then shows.
  const [picked, setPicked] = useState<boolean>();
  const [failed, setFailed] = useState(false);
  if (!data) return null; // never a guess at what is stored
  const id = `auto-${field}`;
  const send = (value: boolean) => {
    const save = track(id, `Couldn't save ${WORDS[field]}. Your choice was undone.`);
    setPicked(value);
    setFailed(false);
    const out = put.mutateAsync({ [field]: value });
    void out.catch(() => undefined).finally(() => { if (save.newest()) setPicked(undefined); });
    return { out, save };
  };
  const heading = () => document.getElementById(id)?.closest('section')?.querySelector<HTMLElement>('h2') ?? null;
  const change = (next: boolean) => {
    const { out, save } = send(next);
    out.then(
      () => saidWithUndo(`Saved: skills are ${next ? '' : 'not '}read again by themselves`, id, () => send(!next).out, heading),
      () => {
        // The message of an earlier press must not stand beside this one's refusal.
        if (save.newest()) { setFailed(true); unsay(id); }
        save.failed();
      },
    );
  };
  return (
    <div>
      <label className="flex min-h-9 w-fit max-w-full items-center gap-2 text-sm max-[839px]:min-h-11 [@media(height<480px)]:min-h-11">
        <input id={id} type="checkbox" className="size-4.5 shrink-0 accent-primary" checked={picked ?? data.settings[field]} aria-describedby={failed ? `${id}-m` : undefined} onChange={(e) => change(e.target.checked)} />
        {WORDS[field]}
      </label>
      {failed && <p id={`${id}-m`} role="alert" className="text-sm text-destructive">Couldn't save. Your choice was undone.</p>}
    </div>
  );
}
