import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { JobDetail, SkillResult } from '@jh/shared';
import { useJobSkills } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { readFold, saveFold } from '@/lib/folds';
import { cn } from '@/lib/utils';
import { useSkillActions, type SkillActions } from './skills/actions';
import { SkillBadge, SkillGroup } from './skills/Badge';
import { SkillGrid } from './skills/Grid';
import { Bars, f1, hidesSome, Legend, MatchingLine, NO_SKILLS, NO_TECH, ORDER, skillsState, Waits, type Item } from './skills/parts';
import { LimitNote } from './skills/Why';

const VIEW = 'jh-skills-view';
const FOLDS = 'jh-skills-folds';
const RESULT = { missing: 0, close: 1, match: 2 };

/** `group`: drawn as a badge a skill. */
type Row = { key: string; item: Item; group: boolean };
type Sizes = Map<string, { width: number; height: number; list: number }>;

const Requirement = ({ group, ...p }: { group: boolean } & React.ComponentProps<typeof SkillBadge>) => (group ? <SkillGroup {...p} /> : <SkillBadge {...p} />);

/** Each badge stays at least as large as it was first drawn at this width of its list, so a press that takes something from it moves none. */
function Badges({ items, sizes, actions, onSettings }: { items: Row[]; sizes: Sizes; actions: SkillActions; onSettings?: () => void }) {
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const ul = list.current!;
    const hold = () => {
      const wide = ul.clientWidth;
      const badges = items.flatMap(({ key }, n) => {
        const li = ul.children[n] as HTMLElement;
        return [{ key, li }, ...[...li.querySelectorAll('li')].map((one, k) => ({ key: `${key} ${k}`, li: one }))];
      });
      // A size from another width is let go, all of them before any is measured: a row's badges stretch each other.
      for (const { key, li } of badges) if (sizes.get(key)?.list !== wide) li.style.minWidth = li.style.minHeight = '';
      for (const { key, li } of badges) {
        let size = sizes.get(key);
        if (size?.list !== wide) {
          const { width, height } = li.getBoundingClientRect();
          if (!width) continue; // not laid out: nothing to hold it to
          sizes.set(key, (size = { width, height, list: wide }));
        }
        li.style.minWidth = `min(${size.width}px, 100%)`;
        li.style.minHeight = `${size.height}px`;
      }
    };
    hold();
    const resized = new ResizeObserver(hold);
    resized.observe(ul);
    return () => resized.disconnect();
  });
  return <ul ref={list} className="flex flex-wrap gap-2">{items.map(({ key, ...x }) => <Requirement key={key} {...x} actions={actions} onSettings={onSettings} />)}</ul>;
}

function Group({ id, title, items, grid, sizes, actions, onSettings }: { id: 'required' | 'nice'; title: string; items: Row[]; grid: boolean; sizes: Sizes; actions: SkillActions; onSettings?: () => void }) {
  const [shut, setShut] = useState(() => readFold(FOLDS, id) ?? false);
  if (!items.length) return null;
  const Chevron = shut ? ChevronRight : ChevronDown;
  return (
    <section>
      <h3 className="text-base">
        <button type="button" aria-expanded={!shut} className="flex min-h-9 w-full items-center gap-2 rounded-md text-left font-semibold outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 compact:min-h-11"
          onClick={() => { setShut(!shut); saveFold(FOLDS, id, !shut); }}>
          <Chevron aria-hidden className="size-4 shrink-0" />{title}{' '}
          <span className="text-sm font-normal text-muted-foreground">{items.filter((x) => x.item.result === 'match').length} of {items.length}</span>
        </button>
      </h3>
      {!shut && <div className="pt-1">{grid ? <SkillGrid items={items} actions={actions} onSettings={onSettings} /> : <Badges items={items} sizes={sizes} actions={actions} onSettings={onSettings} />}</div>}
    </section>
  );
}

function Result({ d, result, noTechnology, sizes, actions, onSettings }: { d: JobDetail; result: SkillResult; noTechnology: boolean; sizes: Sizes; actions: SkillActions; onSettings?: () => void }) {
  const [grid, setGrid] = useState(() => readFold(VIEW, 'grid') ?? false);
  // The order, and whether it shows a badge a skill, are by what each was when the tab was opened: a press changes a badge where it stands.
  const first = useRef(new Map<string, { result: Item['result']; group: boolean }>());
  const items = result.items.map((item, n) => {
    const key = `${n} ${item.need} ${item.name}`;
    if (!first.current.has(key)) first.current.set(key, { result: item.result, group: hidesSome(item) });
    return { key, item, group: first.current.get(key)!.group };
  });
  items.sort((a, b) => RESULT[first.current.get(a.key)!.result] - RESULT[first.current.get(b.key)!.result] || ORDER[a.item.importance] - ORDER[b.item.importance] || a.item.name.length - b.item.name.length);
  const of = (need: Item['need']) => items.filter((x) => x.item.need === need);
  const mine = d.yourScores.skills;
  const score = d.skillScore ?? result.score;
  const group = { grid, sizes, actions, onSettings };
  // The note or line a press lifts keeps its place while the tab is open, so no badge moves up under the finger.
  const limit = useRef(result.limit);
  if (result.limit) limit.current = result.limit;
  const technology = useRef(noTechnology);
  if (noTechnology) technology.current = true;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <p className="min-w-0 text-muted-foreground">
          {mine != null ? `Your own rating, ${f1(mine)}, replaces the match.` : score !== null && `Skill match ${f1(score)}, ${d.scoreShare}% of the score`}
        </p>
        <div role="group" aria-label="View" className="ml-auto inline-flex gap-0.5 rounded-lg bg-muted p-0.5">
          {([['Badges', false], ['Grid', true]] as const).map(([label, v]) => (
            <Button key={label} variant="ghost" aria-pressed={grid === v} className="h-8 px-3 text-muted-foreground aria-pressed:bg-card aria-pressed:font-semibold aria-pressed:text-foreground compact:h-11 compact:min-w-14"
              onClick={() => { setGrid(v); saveFold(VIEW, 'grid', v); }}>{label}</Button>
          ))}
        </div>
      </div>
      <Legend keyed={result.items.some((i) => i.importance === 'core')} />
      {limit.current && (
        <div inert={!result.limit} className={result.limit ? '' : 'invisible'}>
          <LimitNote limit={limit.current} actions={actions} onSettings={onSettings} />
        </div>
      )}
      {technology.current && <p aria-hidden={!noTechnology || undefined} className={cn('text-muted-foreground', !noTechnology && 'invisible')}>{NO_TECH}</p>}
      <Group id="required" title="Required" items={of('required')} {...group} />
      <Group id="nice" title="Nice to have" items={of('nice')} {...group} />
    </>
  );
}

/** The job's Skills tab: what the post asks for against what you have, or why that is not here. */
export function Skills({ d, onResume, onSettings }: { d: JobDetail; onResume?: () => void; onSettings?: () => void }) {
  const q = useJobSkills(d);
  const state = skillsState(q.data, d);
  const actions = useSkillActions(d, q.data?.result?.limit ?? null);
  const sizes = useRef<Sizes>(new Map()).current; // for as long as the tab is open
  return (
    <div data-home data-skills-home tabIndex={-1} className="grid grid-cols-[minmax(0,1fr)] gap-3 outline-none">
      {!q.data && (q.isError
        ? <div role="alert" className="flex flex-wrap items-center gap-3"><p>{q.error.message}</p><Button variant="outline" className="h-9 compact:h-11" onClick={() => void q.refetch()}>Try again</Button></div>
        : <Bars />)}
      {state === 'matching' && <MatchingLine soon={d.matching} />}
      {(state === 'waiting' || state === 'failed' || state === 'none') && <Waits d={d} state={state} skills={q.data!} />}
      {state === 'noSkills' && <p>{NO_SKILLS}</p>}
      {state === 'noResume' && (
        <div className="grid justify-items-start gap-2">
          <p>Your skills come from your resume.</p>
          {onResume && <Button variant="outline" className="h-9 compact:h-11" onClick={onResume}>Add your resume</Button>}
        </div>
      )}
      {state === 'result' && <Result d={d} result={q.data!.result!} noTechnology={q.data!.noTechnology} sizes={sizes} actions={actions} onSettings={onSettings} />}
    </div>
  );
}
