import { useRef } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { JobDetail, JudgedOption, SkillResult, SkillsData } from '@jh/shared';
import { api } from '@/api/client';
import { usePutSkills } from '@/api/hooks';
import { toast } from '@/lib/messages';
import { undoOf } from '@/features/profile/SettingRow';
import { tooSoon } from '@/lib/too-soon';
import { haveIt, stillOurs, turnOff, type Edits } from '../skill-edits';
import { f1, rowOf } from './parts';

type Press = { detail: number };
type Plan = { edits: Edits; undo: Edits; said: string };

/** The rows with a change or its Undo still out, by job and name: kept past the view that pressed, which an Undo outlives. */
const busy = new WeakMap<QueryClient, Set<string>>();

/** A saved skills change is said, with its Undo; `home`: where focus goes once it is taken back. */
export const saidWithUndo = (said: string, id: string, takeBack: () => Promise<unknown>, home: () => HTMLElement | null) =>
  toast(said, { id, undo: undoOf('Changed back', "Couldn't change it back.", takeBack, home) });
/** What an Undo says when every skill it would take back has been changed since. */
export const CHANGED = 'Changed since, so nothing was undone.';
/** A save that failed. `retry`: left out where what was typed is still on screen to send again. */
export const notSaved = (id: string, err: Error, retry?: () => void, what = 'that skill') =>
  toast.error(`Couldn't save ${what}. ${err.message}`, { id, ...(retry && { action: { label: 'Try again', onClick: retry } }) });

/** What + and X do. `row`: the requirement pressed, by name. */
export function useSkillActions(d: JobDetail, limit: SkillResult['limit']) {
  const qc = useQueryClient();
  const put = usePutSkills();
  const at = useRef(new Map<string, number>());
  // When a press in a box last closed it: the box uncovers other badges.
  const boxed = useRef(0);
  const soon = (row: string, e: Press) => tooSoon(e, Math.max(at.current.get(row) ?? 0, boxed.current));
  const out = busy.get(qc) ?? busy.set(qc, new Set()).get(qc)!;
  // Read afresh, not from the cache: the change said is the one this save made.
  const scoreNow = () => api<JobDetail>('GET', `jobs/${d.id}`).then((j) => j.score, () => null);
  const home = (row: string) => (document.querySelector(`[data-job-view="${d.id}"]`) ? rowOf(row) : null) ?? document.querySelector<HTMLElement>('[data-job-view] [data-job-title]');
  const press = (row: string, e: Press, make: (skills: SkillsData['skills']) => Plan) => {
    // A double tap lands on what took the button's place, and a slow save still shows the button pressed.
    const key = `${d.id} ${row}`;
    if (out.has(key) || soon(row, e)) return;
    at.current.set(row, Date.now());
    out.add(key);
    let plan: Plan | null = null;
    let before: number | null = null;
    const id = `skill-${row}`;
    const takeBack = (edits: Edits, saved: SkillsData['skills']) => {
      out.add(key);
      return put.mutateAsync(async (skills) => stillOurs({ edits }, saved, skills))
        .then((sent) => (sent ? undefined : CHANGED)).finally(() => out.delete(key));
    };
    void put.mutateAsync(async (skills) => {
      const next = make(skills);
      if (!Object.keys(next.edits).length) return null;
      before = await scoreNow();
      plan = next;
      return { edits: next.edits };
    }).then(
      async (saved) => {
        if (!plan || !saved) return;
        const { said, undo } = plan;
        const now = before === null ? null : await scoreNow();
        const change = before !== null && now !== null && now !== before ? ` Score ${f1(before)} to ${f1(now)}.` : '';
        saidWithUndo(`${said}${change}`, id, () => takeBack(undo, saved.skills), () => home(row));
      },
      (err: Error) => { notSaved(id, err, () => press(row, { detail: 0 }, make)); },
    ).finally(() => out.delete(key));
  };
  return {
    have: (row: string, option: JudgedOption, e: Press) => press(row, e, (skills) => {
      const { names, edits, undo } = haveIt(option, skills, limit, d.techs);
      return { edits, undo, said: option.off !== undefined ? `${option.off} is on again.` : `${names.join(' and ')} added to My skills.` };
    }),
    off: (row: string, by: string, listed: boolean, e: Press) => press(row, e, (skills) => {
      const plan = turnOff(by, skills, listed);
      return { ...plan, said: Object.values(plan.edits)[0] === null ? `${by} removed from My skills.` : `${by} is off for all jobs.` };
    }),
    /** A press on the name opens the box, but not as the second tap of a + or an X, or of a press in a box. */
    held: soon,
    /** Said after a press in a box has closed it. A key press uncovers nothing under a finger. */
    closed: (e: Press) => { if (e.detail > 0) boxed.current = Date.now(); },
  };
}
export type SkillActions = ReturnType<typeof useSkillActions>;
