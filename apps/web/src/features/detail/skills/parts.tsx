import { useRef, type ReactNode } from 'react';
import { Check, Contrast, Key, LoaderCircle, Minus } from 'lucide-react';
import { haveAndLack, type JobDetail, type JobSkills, type SkillResult } from '@jh/shared';
import { useMatchJob } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { WARN } from '@/features/profile/SettingRow';
import { cn } from '@/lib/utils';

export type Item = SkillResult['items'][number];
export type SkillsState = 'noResume' | 'matching' | 'waiting' | 'failed' | 'none' | 'noSkills' | 'result';

export const f1 = (n: number) => n.toFixed(1);
/** Key skills first. */
export const ORDER = { core: 0, normal: 1, minor: 2 };
/** The row of one skill of a group. */
export const skillRow = (group: string, skill: string) => `${group}: ${skill}`;
/** The row of a requirement on show, its badge or grid row before the note of the same name: the tab not on show keeps both too. */
export const rowOf = (name: string) => {
  const shown = [...document.querySelectorAll<HTMLElement>('[data-item]')].filter((x) => !x.closest('[hidden], [inert]'));
  const exact = shown.filter((x) => x.dataset.item === name);
  // A skill of a group has no row of its own in the grid: the group's then.
  const all = exact.length ? exact : shown.filter((x) => name.startsWith(skillRow(x.dataset.item!, '')))
    .sort((a, b) => b.dataset.item!.length - a.dataset.item!.length);
  return all.find((x) => x.matches('li, tr')) ?? all[0] ?? null;
};

/** What the Skills tab and Why show of a job's match; null: nothing (the match is off, not loaded, or never scored). */
export function skillsState(s: JobSkills | undefined, d: JobDetail): SkillsState | null {
  if (!s) return null;
  if (s.reason === 'no resume') return 'noResume';
  if (d.matching) return 'matching';
  // A match behind the score stays on show while a new one is made.
  if (s.result && (s.reason === null || (d.skillScore != null && s.result.score !== null))) return 'result';
  switch (s.reason) {
    case 'queued':
    case 'running':
    case 'paused':
    case 'list pending':
      return (s.waiting ?? s.error) ? 'waiting' : 'matching';
    case 'failed':
    case 'list failed':
      return 'failed';
    case 'not matched':
      return 'none';
    case 'no skills listed':
      return 'noSkills';
    default:
      return null;
  }
}

/** Where focus goes after a press that changes a skill: the row's name, which changes nothing; for a note, which goes, what holds it. */
export const afterPress = (from: HTMLElement) => from.closest('li')?.querySelector<HTMLElement>('button') ?? from.closest('tr') ?? from.closest<HTMLElement>('[data-home]');

type Option = Item['options'][number];
/** Met by one of several skills while you lack another: it says both. */
export const hidesSome = (i: Item) => { const { have, lack } = haveAndLack(i); return have.length > 0 && lack.length > 0; };
/** "A, B and C" */
export const listed = (words: string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);
const NAME_MAX = 80; // PUT /skills refuses a longer name
const fits = (name: string) => name.trim().length <= NAME_MAX;
/** No + for a skill that could not be saved: a name is never cut to fit. A skill you turned off keeps the name it has. */
export const canHave = (o: Option) => o.off !== undefined || fits(o.skill);
export const canTurnOff = (o: Option) => o.by !== null || fits(o.skill);
/** "I have this": true where it has to ask which one. A skill you turned off needs no asking. */
export const haveOption = (options: Option[]) => options.find((o) => o.off !== undefined) ?? (options.length > 1 ? null : options[0]);

export const NO_SKILLS = "This post lists no skills. This is the AI's score.";
export const NO_TECH = 'This post names no technology, only general skills.';

export const Bars = () => <div aria-hidden>{[100, 85, 60].map((w) => <Skeleton key={w} className="my-3 h-3" style={{ width: `${w}%` }} />)}</div>;
/** `soon`: the job shows no number yet. One shown may wait behind other jobs, so no time is promised there. */
export const MatchingLine = ({ soon }: { soon?: boolean }) => (
  <>
    <p role="status" className="flex items-center gap-2"><LoaderCircle aria-hidden className="size-4 shrink-0 animate-spin motion-reduce:animate-none" />Matching your skills.{soon && ' About half a minute.'}</p>
    <Bars />
  </>
);

/** The box in the match's place, with its button. `onButton` runs at the press: the box goes with what the button starts. */
export function Waits({ d, state, skills }: { d: JobDetail; state: 'waiting' | 'failed' | 'none'; skills: JobSkills }) {
  const match = useMatchJob(d.id);
  const out = useRef(false); // a second click lands before the render that would say the first is out
  const button = (label: string) => (
    <Button variant="outline" className="h-9 bg-card text-foreground compact:h-11" onClick={(e) => {
      if (out.current) return;
      out.current = true;
      e.currentTarget.closest<HTMLElement>('[data-home]')?.focus({ preventScroll: true });
      match.mutate(undefined, { onSettled: () => { out.current = false; } });
    }}>{label}</Button>
  );
  if (state === 'none') return <div className="flex flex-wrap items-center gap-3"><p className="min-w-0 flex-1 basis-48">Skills not matched yet. This is the AI's score.</p>{button('Match my skills')}</div>;
  return (
    <div role={state === 'failed' ? 'alert' : 'status'} className={cn(WARN, 'flex flex-wrap items-center gap-x-3 gap-y-2 text-foreground')}>
      <span className="min-w-0 flex-1 basis-40 wrap-anywhere">{state === 'failed' ? "Your skills could not be matched. This is the AI's score." : (skills.waiting ?? skills.error)}</span>
      {button('Try again')}
    </div>
  );
}

const ICON = { missing: [Minus, 'text-mid', 'Missing: '], close: [Contrast, 'text-mid [&_path]:fill-current', 'Close: '], match: [Check, 'text-hi', 'You have it: '] } as const;
export function StateIcon({ result, className }: { result: Item['result']; className?: string }) {
  const [Icon, tone, word] = ICON[result];
  return <span className={cn('inline-flex shrink-0', className)}><Icon aria-hidden className={cn('size-[14px]', tone)} /><span className="sr-only">{word}</span></span>;
}

export const KeyIcon = ({ item, className }: { item: Item; className?: string }) => item.importance === 'core' && (
  <span title="Key skill" className={cn('inline-flex shrink-0 align-[-2px]', className)}><Key aria-hidden className="size-[14px]" /><span className="sr-only">Key skill: </span></span>
);

export const Legend = ({ keyed }: { keyed: boolean }) => (
  <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
    {([['Missing', Minus, 'text-mid'], ['Close', Contrast, 'text-mid [&_path]:fill-current'], ['You have', Check, 'text-hi'], ...(keyed ? [['Key skill', Key, ''] as const] : [])] as const).map(([word, Icon, tone]) => (
      <span key={word} className="inline-flex items-center gap-1"><Icon aria-hidden className={cn('size-3.5', tone)} />{word}</span>
    ))}
  </p>
);

export const LinkButton = ({ className, ...p }: React.ComponentProps<typeof Button> & { children: ReactNode }) => (
  <Button variant="link" className={cn('h-auto min-h-6 justify-start p-0 text-left whitespace-normal underline compact:min-h-11 compact:min-w-11', className)} {...p} />
);
