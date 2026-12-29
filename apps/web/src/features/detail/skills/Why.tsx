import { haveAndLack, SKILL_LIMIT, type JobDetail, type JobSkills, type SkillResult } from '@jh/shared';
import type { SkillActions } from './actions';
import { afterPress, canHave, f1, haveOption, hidesSome, KeyIcon, LinkButton, NO_TECH, ORDER, type Item } from './parts';
import { SkillBox, useBox } from './SkillBox';

const LIMIT = {
  language: (name: string) => `the main language is ${name}.`,
  product: (name: string) => `the job needs ${name}.`,
  kind: (name: string) => `${name} is not on your resume.`,
};

/** What holds Skills at 4, in the post's words. A product has no "I have this". */
export function LimitNote({ limit, actions, onSettings }: { limit: NonNullable<SkillResult['limit']>; actions: SkillActions; onSettings?: () => void }) {
  const box = useBox();
  return (
    <div data-item={limit.name} tabIndex={-1} className="rounded-lg bg-new-soft px-3.5 py-2.5 outline-none">
      <p className="font-semibold wrap-anywhere">Skills held at {SKILL_LIMIT}: {LIMIT[limit.by](limit.name)}</p>
      <q className="mt-0.5 block text-muted-foreground wrap-anywhere">{limit.quote.length > 150 ? `${limit.quote.slice(0, 147)}...` : limit.quote}</q>
      {limit.by !== 'product' && limit.options.some(canHave) && (
        <SkillBox box={box} name={limit.name} options={limit.options} actions={actions} onSettings={onSettings}>
          <span className="inline-block">
            <LinkButton onClick={(e) => {
              const option = haveOption(limit.options);
              if (!option) return box.open('add', e);
              afterPress(e.currentTarget)?.focus({ preventScroll: true });
              actions.have(limit.name, option, e);
            }}>I have this</LinkButton>
          </span>
        </SkillBox>
      )}
    </div>
  );
}

const byKey = (items: Item[]) => [...items].sort((a, b) => ORDER[a.importance] - ORDER[b.importance]);
const names = (items: Item[]) => byKey(items)
  .map((i, n) => <span key={n}>{n > 0 && ', '}<KeyIcon item={i} className="mr-0.5" />{i.name}</span>);

/** Why's part of the match: the required skills it lacks, by name, and what you lack where another skill is enough. */
export function Requirements({ d, skills, actions, onAll, onSettings }: { d: JobDetail; skills: JobSkills; actions: SkillActions; onAll?: () => void; onSettings?: () => void }) {
  const { required, items, limit } = skills.result!;
  const of = (result: Item['result']) => items.filter((i) => i.need === 'required' && i.result === result);
  const missing = of('missing');
  const close = of('close');
  const met = byKey(items.filter(hidesSome));
  const also = [...new Set([...met.filter((i) => i.need === 'required'), ...met.filter((i) => i.need === 'nice')].flatMap((i) => haveAndLack(i).lack.map((o) => o.skill)))];
  const mine = d.yourScores.skills;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-1">
      {required.total > 0 && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <h3 className="text-base font-semibold">{required.matched} of {required.total} required skills</h3>
          {onAll && <LinkButton onClick={onAll}>See all skills</LinkButton>}
        </div>
      )}
      {skills.noTechnology && <p className="text-muted-foreground">{NO_TECH}</p>}
      {required.total > 0 && <p className="wrap-anywhere"><b>Missing:</b> {missing.length ? names(missing) : 'none'}</p>}
      {close.length > 0 && <p className="wrap-anywhere"><b>Close:</b> {names(close)}</p>}
      {also.length > 0 && <p className="wrap-anywhere"><b>Also named, you lack:</b> {also.join(', ')}</p>}
      {mine != null && <p className="text-muted-foreground">Your own rating, {f1(mine)}, replaces the match.</p>}
      {limit && <div className="mt-2"><LimitNote limit={limit} actions={actions} onSettings={onSettings} /></div>}
    </div>
  );
}
